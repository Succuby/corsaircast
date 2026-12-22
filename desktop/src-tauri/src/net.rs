//! Shared web client and the rule for which addresses we will contact.
use reqwest::{redirect::Policy, Client, Url};
use std::{net::IpAddr, time::Duration};

pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CorsairCast/0.1";

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !(v.is_private() || v.is_loopback() || v.is_link_local() || v.is_unspecified() || v.is_broadcast() || v.is_multicast())
        }
        IpAddr::V6(v) => match v.to_ipv4_mapped() {
            Some(v4) => is_public_ip(IpAddr::V4(v4)),
            None => {
                !(v.is_loopback() || v.is_unspecified() || v.is_multicast() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80)
            }
        },
    }
}

/// Channel lists are written by strangers, so never let one point at the
/// user's own router or other devices at home.
pub fn is_public_url(u: &Url) -> bool {
    if !matches!(u.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = u.host_str() else { return false };
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<IpAddr>() {
        Ok(ip) => is_public_ip(ip),
        Err(_) => {
            let h = host.trim_end_matches('.').to_ascii_lowercase();
            h.contains('.') && !h.ends_with(".local") && !h.ends_with(".localhost") && !h.ends_with(".lan")
        }
    }
}

pub fn client() -> Client {
    Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(6))
        .pool_max_idle_per_host(1)
        .pool_idle_timeout(Duration::from_secs(10))
        .redirect(Policy::custom(|a| {
            if a.previous().len() > 6 || !is_public_url(a.url()) {
                a.stop()
            } else {
                a.follow()
            }
        }))
        .build()
        .expect("web client")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_addresses() {
        for (u, ok) in [
            ("https://example.com/a.m3u8", true),
            ("http://45.186.106.147:8880/x", true),
            ("http://192.168.1.1/", false),
            ("http://127.0.0.1:8080/", false),
            ("http://2130706433/", false),
            ("http://localhost/", false),
            ("http://router.lan/", false),
            ("http://[::1]/", false),
            ("http://[::ffff:10.0.0.1]/", false),
            ("file:///c:/x", false),
            ("rtmp://example.com/x", false),
        ] {
            assert_eq!(Url::parse(u).is_ok_and(|u| is_public_url(&u)), ok, "{u}");
        }
    }
}
