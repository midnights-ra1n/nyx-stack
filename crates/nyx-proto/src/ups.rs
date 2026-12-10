//! UPSes as the two usual daemons tell of them: NUT (any brand, Eaton included) and apcupsd
//! (APC). The agent asks those of its own host, the monitor those of the network.

use crate::Ups;
use std::{
    io::{BufRead, BufReader, Error, Read, Result, Write},
    net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs},
    time::Duration,
};

pub const NUT_PORT: u16 = 3493;
/// More lines than any UPS has variables: a server that never ends its list is dropped.
const LINES: usize = 1000;
/// Longer than any line of NUT, or any record of apcupsd.
const LINE: u64 = 4096;

/// `address` is a name or an IP address, with a port or not.
pub fn connect(address: &str, port: u16) -> Result<TcpStream> {
    let address = address.trim();
    let addr: SocketAddr = match address.parse::<IpAddr>() {
        Ok(ip) => (ip, port).into(),
        Err(_) if address.contains(':') => first(address)?,
        Err(_) => first((address, port))?,
    };
    let conn = TcpStream::connect_timeout(&addr, Duration::from_secs(2))?;
    conn.set_read_timeout(Some(Duration::from_secs(5)))?;
    conn.set_write_timeout(Some(Duration::from_secs(5)))?;
    Ok(conn)
}

fn first(a: impl ToSocketAddrs) -> Result<SocketAddr> {
    a.to_socket_addrs()?.next().ok_or_else(|| Error::other("unknown host name"))
}

/// Every UPS of a NUT server, in clear text: for the one of this machine.
pub fn nut(address: &str) -> Result<Vec<Ups>> {
    nut_over(connect(address, NUT_PORT)?)
}

/// Every UPS of a NUT server, over an open connection. One whose driver lost it has no status.
pub fn nut_over(conn: impl Read + Write) -> Result<Vec<Ups>> {
    let mut conn = BufReader::new(conn);
    let mut list = |query: String| -> Result<std::result::Result<Vec<String>, String>> {
        conn.get_mut().write_all(format!("LIST {query}\n").as_bytes())?;
        let mut out = vec![];
        for _ in 0..LINES {
            let mut line = String::new();
            if conn.by_ref().take(LINE).read_line(&mut line)? == 0 {
                return Err(Error::other("the server closed the connection"));
            }
            let line = line.trim_end();
            if let Some(e) = line.strip_prefix("ERR ") {
                return Ok(Err(e.into()));
            }
            if line.starts_with("END LIST") {
                return Ok(Ok(out));
            }
            out.push(line.into());
        }
        Err(Error::other("this is no NUT server"))
    };
    let ups = list("UPS".into())?.map_err(|e| Error::other(format!("NUT answered {e}")))?;
    let names = ups.iter().filter_map(|l| l.strip_prefix("UPS ")?.split(' ').next());
    names
        .map(|n| match list(format!("VAR {n}"))? {
            Ok(lines) => Ok(nut_ups(n, &lines)),
            Err(e) if e == "DATA-STALE" || e == "DRIVER-NOT-CONNECTED" => Ok(nut_ups(n, &[])),
            Err(e) => Err(Error::other(format!("NUT answered {e}"))),
        })
        .collect()
}

/// Lines such as `VAR eaton battery.charge "100"`.
fn nut_ups(name: &str, lines: &[String]) -> Ups {
    let var = |key: &str| lines.iter().find_map(|l| Some(l.strip_prefix("VAR ")?.split_once(' ')?.1.strip_prefix(key)?.strip_prefix(" \"")?.strip_suffix('"')?.to_string()));
    let num = |key: &str| var(key).and_then(|v| v.parse::<f32>().ok());
    Ups {
        name: name.into(),
        model: var("ups.model").or_else(|| var("device.model")).unwrap_or_default().trim().to_string(),
        status: var("ups.status").unwrap_or_default(),
        charge_pct: num("battery.charge"),
        runtime_s: num("battery.runtime").map(|v| v as u64),
        load_pct: num("ups.load"),
    }
}

/// The UPS of an apcupsd daemon, through its network server, port 3551 by default.
pub fn apcupsd(address: &str) -> Result<Ups> {
    let mut conn = connect(address, 3551)?;
    // Both ways, a record is its length on two bytes then its text; an empty one ends the answer.
    conn.write_all(b"\x00\x06status")?;
    let mut text = String::new();
    for _ in 0..LINES {
        let mut len = [0; 2];
        conn.read_exact(&mut len)?;
        let len = u64::from(u16::from_be_bytes(len));
        if len == 0 {
            return Ok(apc_ups(&text));
        }
        if len > LINE {
            break;
        }
        let mut record = vec![0; len as usize];
        conn.read_exact(&mut record)?;
        text += &String::from_utf8_lossy(&record);
        text.push('\n');
    }
    Err(Error::other("this is no apcupsd server"))
}

/// Lines such as `BCHARGE  : 100.0 Percent`, with the status put in the words of NUT.
fn apc_ups(text: &str) -> Ups {
    let var = |key: &str| text.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.trim() == key).map(|(_, v)| v.trim()));
    let num = |key: &str| var(key)?.split(' ').next()?.parse::<f32>().ok();
    let flags = var("STATUS").unwrap_or_default();
    let status = [("ONLINE", "OL"), ("ONBATT", "OB"), ("LOWBATT", "LB"), ("REPLACEBATT", "RB"), ("OVERLOAD", "OVER")];
    let has = |f: &str| flags.split_whitespace().any(|s| s == f);
    Ups {
        name: var("UPSNAME").filter(|n| !n.is_empty()).unwrap_or("apc").into(),
        model: var("MODEL").unwrap_or_default().into(),
        // The daemon runs but its cable does not answer: what follows is old.
        status: if has("COMMLOST") { String::new() } else { status.iter().filter(|(f, _)| has(f)).map(|(_, s)| *s).collect::<Vec<_>>().join(" ") },
        charge_pct: num("BCHARGE"),
        runtime_s: num("TIMELEFT").map(|m| (m * 60.0) as u64),
        load_pct: num("LOADPCT"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn a_nut_server_is_asked_in_its_protocol() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (mut c, _) = server.accept().unwrap();
            for line in BufReader::new(c.try_clone().unwrap()).lines().map_while(Result::ok) {
                let answer = match line.as_str() {
                    "LIST UPS" => "BEGIN LIST UPS\nUPS eaton \"Eaton in the rack\"\nUPS lost \"\"\nEND LIST UPS\n",
                    "LIST VAR eaton" => "BEGIN LIST VAR eaton\nVAR eaton battery.charge \"97\"\nVAR eaton battery.charge.low \"20\"\nVAR eaton battery.runtime \"1860\"\nVAR eaton ups.model \"Ellipse PRO 850\"\nVAR eaton ups.status \"OB DISCHRG\"\nEND LIST VAR eaton\n",
                    _ => "ERR DATA-STALE\n",
                };
                c.write_all(answer.as_bytes()).unwrap();
            }
        });
        assert_eq!(nut(&addr).unwrap(), [
            Ups { name: "eaton".into(), model: "Ellipse PRO 850".into(), status: "OB DISCHRG".into(), charge_pct: Some(97.0), runtime_s: Some(1860), load_pct: None },
            Ups { name: "lost".into(), ..Ups::default() },
        ]);

        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap().to_string();
        std::thread::spawn(move || server.accept().unwrap().0.write_all(b"BEGIN LIST UPS\nUPS ups \"\"\nEND LIST UPS\nERR ACCESS-DENIED\n").unwrap());
        assert!(nut(&addr).is_err(), "refused is not unplugged");
    }

    #[test]
    fn apcupsd_is_asked_in_its_protocol() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let (mut c, _) = server.accept().unwrap();
            let mut ask = [0; 8];
            c.read_exact(&mut ask).unwrap();
            assert_eq!(&ask, b"\x00\x06status");
            for l in ["UPSNAME  : rack\n", "MODEL    : Smart-UPS 1500 \n", "STATUS   : ONBATT LOWBATT \n", "LOADPCT  : 12.5 Percent\n", "BCHARGE  : 9.0 Percent\n", "TIMELEFT : 2.5 Minutes\n", ""] {
                c.write_all(&(l.len() as u16).to_be_bytes()).unwrap();
                c.write_all(l.as_bytes()).unwrap();
            }
        });
        assert_eq!(apcupsd(&addr).unwrap(), Ups { name: "rack".into(), model: "Smart-UPS 1500".into(), status: "OB LB".into(), charge_pct: Some(9.0), runtime_s: Some(150), load_pct: Some(12.5) });
        assert_eq!(apc_ups("STATUS   : COMMLOST ONLINE\n").status, "", "what it says is old");
    }
}
