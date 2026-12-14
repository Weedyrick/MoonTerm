use crate::ssh::Profile;
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};

fn ssh() -> String {
    "ssh".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn legacy() -> Value {
        json!({"id":"01a69a61-5015-4c4e-b289-ef209db5f92f","name":"Lab","host":"127.0.0.1","user":"test","auth":"agent","key":"","port":22})
    }
    #[test]
    fn existing_profiles_keep_both_channels() {
        let p = Profile::from(&legacy()).unwrap();
        assert_eq!(p.transport, "ssh");
        assert_eq!(p.options.keep_alive, 30);
        assert_eq!(p.options.family, "auto");
        assert_eq!(p.options.login_mode, "inherit");
    }
    #[test]
    fn serial_requires_a_com_name_and_supported_settings() {
        let mut p = legacy();
        p["transport"] = json!("serial");
        p["host"] = json!("COM10");
        p["options"] = json!({"baud":460800,"bits":7,"parity":"even","stops":2,"flow":"hardware"});
        p["key"] = json!("do not persist");
        let result = Profile::from(&p).unwrap();
        assert_eq!(result.host, "com10");
        assert!(result.user.is_empty() && result.key.is_empty());
        for invalid in ["COM0", "COM01", "COM65536", "COM3:", "LPT1", "CON"] {
            p["host"] = json!(invalid);
            assert!(Profile::from(&p).is_err());
        }
        p["host"] = json!("COM7");
        p["options"]["bits"] = json!(9);
        assert!(Profile::from(&p).is_err());
        for value in [0, 49, 4000001] {
            assert!(validate_baud(value).is_err());
        }
        for value in [50, 9600, 115200, 4000000] {
            assert!(validate_baud(value).is_ok());
        }
    }
    #[test]
    fn validates_single_endpoint_and_connection_options() {
        let mut p = legacy();
        for bad in ["-x", "one two", "host:22", "one,two", "../host", ""] {
            p["host"] = json!(bad);
            assert!(Profile::from(&p).is_err());
        }
        p["host"] = json!("::1");
        assert!(Profile::from(&p).is_ok());
        for bad in [
            json!({"loginMode":"force"}),
            json!({"timeout":0}),
            json!({"family":"v7"}),
            json!({"directory":"relative"}),
            json!({"term":"other"}),
        ] {
            p["options"] = bad;
            assert!(Profile::from(&p).is_err());
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub timeout: u16,
    pub keep_alive: u16,
    pub missed: u8,
    pub compression: bool,
    pub family: String,
    pub directory: String,
    pub term: String,
    pub line_end: String,
    pub local_echo: bool,
    pub backspace: String,
    pub baud: u32,
    pub bits: u8,
    pub parity: String,
    pub stops: u8,
    pub flow: String,
    pub shell: String,
    pub desktop: String,
    pub group: String,
    pub palette: String,
    pub favorite: bool,
    pub login_mode: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            timeout: 15,
            keep_alive: 30,
            missed: 3,
            compression: false,
            family: "auto".into(),
            directory: String::new(),
            term: "xterm-256color".into(),
            line_end: "cr".into(),
            local_echo: false,
            backspace: "del".into(),
            baud: 115200,
            bits: 8,
            parity: "none".into(),
            stops: 1,
            flow: "none".into(),
            shell: "powershell".into(),
            desktop: "window".into(),
            group: String::new(),
            palette: String::new(),
            favorite: false,
            login_mode: "inherit".into(),
        }
    }
}
pub fn default_transport() -> String {
    ssh()
}
pub fn validate_baud(baud: u32) -> Result<()> {
    ensure!(
        (50..=4_000_000).contains(&baud),
        "Enter a baud rate between 50 and 4,000,000."
    );
    Ok(())
}
impl Profile {
    pub fn secure(&self) -> bool {
        matches!(self.transport.as_str(), "ssh" | "sftp" | "terminal")
    }
    pub fn validate_options(&self) -> Result<()> {
        let o = &self.options;
        ensure!(
            matches!(
                self.transport.as_str(),
                "ssh" | "terminal" | "sftp" | "serial" | "telnet" | "tcp" | "local" | "rdp"
            ),
            "Unsupported connection type."
        );
        ensure!(
            matches!(o.login_mode.as_str(), "inherit" | "auto" | "ask" | "review"),
            "Invalid session opening preference."
        );
        ensure!(
            self.transport != "sftp" || self.auth != "interactive",
            "Interactive authentication requires an SSH terminal."
        );
        ensure!(
            (3..=120).contains(&o.timeout) && o.keep_alive <= 3600 && (1..=20).contains(&o.missed),
            "Check timeout and keepalive settings."
        );
        ensure!(
            matches!(o.family.as_str(), "auto" | "ipv4" | "ipv6")
                && matches!(
                    o.term.as_str(),
                    "xterm-256color" | "xterm" | "vt100" | "linux"
                ),
            "Invalid terminal or address family."
        );
        ensure!(
            o.group.len() <= 128 && !o.group.chars().any(char::is_control),
            "Invalid session group."
        );
        ensure!(
            o.directory.is_empty()
                || (o.directory.starts_with('/') && !o.directory.chars().any(char::is_control)),
            "Use an absolute SFTP start directory."
        );
        ensure!(
            matches!(o.shell.as_str(), "powershell" | "cmd" | "wsl")
                && matches!(o.desktop.as_str(), "window" | "full" | "multi"),
            "Invalid local session settings."
        );
        ensure!(
            matches!(o.line_end.as_str(), "cr" | "crlf" | "lf")
                && matches!(o.backspace.as_str(), "del" | "bs"),
            "Invalid key mapping."
        );
        ensure!(
            o.palette.len() <= 32 && o.palette.bytes().all(|b| b.is_ascii_lowercase()),
            "Invalid terminal theme."
        );
        if self.transport == "serial" {
            validate_baud(o.baud)?;
            let n = self
                .host
                .strip_prefix("com")
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or_default();
            ensure!(
                n > 0 && self.host == format!("com{n}"),
                "Choose a valid Windows COM port."
            );
            ensure!(
                (5..=8).contains(&o.bits)
                    && matches!(o.parity.as_str(), "none" | "even" | "odd")
                    && matches!(o.flow.as_str(), "none" | "hardware" | "software")
                    && matches!(o.stops, 1 | 2),
                "Invalid serial settings."
            );
        }
        Ok(())
    }
}
