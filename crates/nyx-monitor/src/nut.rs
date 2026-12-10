//! NUT servers of the network, encrypted whenever they can be. Their certificates are nearly
//! always self-signed, so each is remembered the first time, as SSH does: from then on the server
//! must show the same one, and may not go back to clear text.

use nyx_proto::{sha256_hex, ups, Ups};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{ring, verify_tls12_signature, verify_tls13_signature, CryptoProvider},
    pki_types::{CertificateDer, ServerName, UnixTime},
    ClientConfig, ClientConnection, DigitallySignedStruct, SignatureScheme, StreamOwned,
};
use std::{
    io::{Error, Read, Result, Write},
    net::TcpStream,
    sync::Arc,
};

type Tls = StreamOwned<ClientConnection, TcpStream>;

/// Takes any certificate, but still checks that the server holds its key: whose it is gets
/// settled by its fingerprint, once the handshake is over.
#[derive(Debug)]
struct AnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// Asks the server to encrypt. `None` when it does not know how.
fn starttls(mut tcp: TcpStream) -> Result<Option<(Tls, String)>> {
    tcp.write_all(b"STARTTLS\n")?;
    // Byte by byte: what follows the line already belongs to the handshake.
    let (mut line, mut byte) = (vec![], [0]);
    while line.len() < 200 && byte != *b"\n" {
        tcp.read_exact(&mut byte)?;
        line.push(byte[0]);
    }
    if !line.starts_with(b"OK STARTTLS") {
        return Ok(None);
    }
    let provider = Arc::new(ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(Error::other)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AnyCert(provider)))
        .with_no_client_auth();
    let mut conn = ClientConnection::new(Arc::new(config), ServerName::try_from("nut").map_err(Error::other)?).map_err(Error::other)?;
    conn.complete_io(&mut tcp)?;
    let print = conn.peer_certificates().and_then(|c| c.first()).map(|c| sha256_hex(c)).ok_or_else(|| Error::other("the server sent no certificate"))?;
    Ok(Some((StreamOwned::new(conn, tcp), print)))
}

/// Every UPS of the server, and the fingerprint of its certificate, empty in clear text. `known`
/// is the one it showed before, empty the first time.
pub fn read(address: &str, known: &str) -> Result<(Vec<Ups>, String)> {
    let open = || ups::connect(address, ups::NUT_PORT);
    match starttls(open()?) {
        Ok(Some((_, print))) if !known.is_empty() && print != known => Err(Error::other("the certificate of this server changed: forget the old one if you renewed it")),
        Ok(Some((tls, print))) => Ok((ups::nut_over(tls)?, print)),
        Ok(None) if !known.is_empty() => Err(Error::other("this server stopped encrypting: forget its certificate if you turned encryption off")),
        Err(e) if !known.is_empty() => Err(e),
        // It cannot encrypt, or not in a way still safe to use.
        _ => Ok((ups::nut_over(open()?)?, String::new())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::{asn1::Asn1Time, hash::MessageDigest, pkey::PKey, rsa::Rsa, ssl::{SslAcceptor, SslMethod}, x509::{X509Builder, X509NameBuilder}};
    use std::{io::{BufRead, BufReader}, net::TcpListener};

    fn answer(c: impl Read + Write) {
        let mut c = BufReader::new(c);
        loop {
            let mut line = String::new();
            if c.read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            let a = match line.trim() {
                "LIST UPS" => "BEGIN LIST UPS\nUPS e \"\"\nEND LIST UPS\n",
                "LIST VAR e" => "BEGIN LIST VAR e\nVAR e ups.status \"OL\"\nEND LIST VAR e\n",
                _ => "ERR FEATURE-NOT-CONFIGURED\n",
            };
            c.get_mut().write_all(a.as_bytes()).unwrap();
        }
    }

    /// As upsd does it, with OpenSSL and a self-signed certificate. `tls` off: one built without.
    fn server(tls: bool) -> String {
        let key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
        let mut name = X509NameBuilder::new().unwrap();
        name.append_entry_by_text("CN", "upsd").unwrap();
        let name = name.build();
        let mut cert = X509Builder::new().unwrap();
        cert.set_version(2).unwrap();
        cert.set_subject_name(&name).unwrap();
        cert.set_issuer_name(&name).unwrap();
        cert.set_pubkey(&key).unwrap();
        cert.set_not_before(&Asn1Time::days_from_now(0).unwrap()).unwrap();
        cert.set_not_after(&Asn1Time::days_from_now(1).unwrap()).unwrap();
        cert.sign(&key, MessageDigest::sha256()).unwrap();
        let mut ssl = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls()).unwrap();
        ssl.set_private_key(&key).unwrap();
        ssl.set_certificate(&cert.build()).unwrap();
        let ssl = ssl.build();
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            for mut c in l.incoming().map_while(Result::ok) {
                let mut first = [0; 9];
                if tls && c.peek(&mut first).is_ok() && &first == b"STARTTLS\n" {
                    c.read_exact(&mut first).unwrap();
                    c.write_all(b"OK STARTTLS\n").unwrap();
                    if let Ok(s) = ssl.accept(c) { answer(s) }
                } else {
                    answer(c);
                }
            }
        });
        addr
    }

    #[test]
    fn encrypts_when_it_can_and_never_steps_back() {
        let (a, b, plain) = (server(true), server(true), server(false));
        let (list, print) = read(&a, "").unwrap();
        assert_eq!((list[0].status.as_str(), print.len()), ("OL", 64));
        assert!(read(&a, &print).is_ok());
        assert!(read(&b, &print).unwrap_err().to_string().contains("changed"), "another server in its place");
        assert_eq!(read(&plain, "").unwrap().1, "");
        assert!(read(&plain, &print).unwrap_err().to_string().contains("stopped encrypting"));
    }
}
