//! The codes of authenticator apps: TOTP (RFC 6238) as they all do it, six digits of
//! HMAC-SHA1 that change every 30 seconds.

use ring::hmac;

const PERIOD_S: u64 = 30;

/// Which code is current at `now`, in Unix seconds.
pub fn step(now: u64) -> u64 {
    now / PERIOD_S
}

pub fn code(secret: &[u8], step: u64) -> String {
    let tag = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret), &step.to_be_bytes());
    let h = tag.as_ref();
    let at = (h[19] & 15) as usize;
    let n = u32::from_be_bytes([h[at] & 0x7f, h[at + 1], h[at + 2], h[at + 3]]);
    format!("{:06}", n % 1_000_000)
}

/// As apps want a secret typed: RFC 4648 base32, without padding.
pub fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let (mut out, mut held, mut bits) = (String::new(), 0u32, 0);
    for b in bytes {
        held = held << 8 | u32::from(*b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[(held >> bits & 31) as usize] as char);
        }
        held &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(ALPHABET[(held << (5 - bits) & 31) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vectors of RFC 6238, appendix B, and of RFC 4648, section 10.
    #[test]
    fn codes_are_those_of_the_standard() {
        let secret = b"12345678901234567890";
        for (now, want) in [(59, "287082"), (1_111_111_109, "081804"), (20_000_000_000, "353130")] {
            assert_eq!(code(secret, step(now)), want);
        }
        assert_eq!((base32(b"foobar"), base32(b"foob"), base32(b"")), ("MZXW6YTBOI".into(), "MZXW6YQ".into(), String::new()));
    }
}
