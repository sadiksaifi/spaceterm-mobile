//! The links a screen's cells carry: a program's OSC 8 hyperlinks and the web addresses the
//! Machine found in plain text, which it sends alike. As on Desktop, only a web address opens from
//! a Pane on another Machine: a file link names a file on the Machine, which this device has not.
use spaceterm_protocol::pane::effects::Hyperlink;
use spaceterm_protocol::protocol::limits::MAX_LINK_BYTES;
use std::sync::Arc;

/// A web address a tap opens, and the cells it covers from its first to its last, both included,
/// across the rows it wraps onto.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TerminalLink {
    pub address: String,
    pub start_line: u64,
    pub start_column: u16,
    pub end_line: u64,
    pub end_column: u16,
}

/// `link` as a cell keeps it: a web address Desktop would open, or `None`.
pub(crate) fn resolve(link: &Hyperlink) -> Option<Arc<Hyperlink>> {
    let Hyperlink::Url(value) = link else {
        return None;
    };
    let valid =
        !value.is_empty() && value.len() <= MAX_LINK_BYTES && !value.chars().any(char::is_control);
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"));
    (valid && rest.is_some_and(|rest| !rest.is_empty())).then(|| Arc::new(link.clone()))
}

/// The web address `link` opens.
pub(crate) fn address(link: &Hyperlink) -> Option<&str> {
    match link {
        Hyperlink::Url(value) => Some(value),
        Hyperlink::File(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opens(link: Hyperlink) -> bool {
        resolve(&link).is_some()
    }

    #[test]
    fn only_a_web_address_opens() {
        assert!(opens(Hyperlink::Url("https://example.com/a?b".into())));
        assert!(opens(Hyperlink::Url("http://example.com".into())));
        for refused in [
            "https://",
            "ftp://example.com",
            "javascript:alert(1)",
            "https://a\nb",
        ] {
            assert!(!opens(Hyperlink::Url(refused.into())), "{refused}");
        }
        assert!(!opens(Hyperlink::Url(format!(
            "https://{}",
            "a".repeat(MAX_LINK_BYTES)
        ))));
        assert!(!opens(Hyperlink::File("/etc/hosts".into())));
    }
}
