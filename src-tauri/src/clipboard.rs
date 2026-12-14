use anyhow::{Context, Result};

// Another application can hold the clipboard briefly. Wait on a worker, never the webview.
pub(crate) fn retry(mut write: impl FnMut() -> Result<(), arboard::Error>) -> Result<()> {
    for ms in [40, 100] {
        match write() {
            Ok(()) => return Ok(()),
            Err(arboard::Error::ClipboardOccupied) => {
                std::thread::sleep(std::time::Duration::from_millis(ms))
            }
            Err(e) => {
                return Err(e).context("Could not write to the clipboard. Try copying again.")
            }
        }
    }
    write().context("Could not write to the clipboard. Try copying again.")
}

pub fn put(text: &str) -> Result<()> {
    retry(|| arboard::Clipboard::new().and_then(|mut c| c.set_text(text)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn busy_then_available() {
        let mut attempts = 0;
        retry(|| {
            attempts += 1;
            if attempts == 1 {
                Err(arboard::Error::ClipboardOccupied)
            } else {
                Ok(())
            }
        })
        .unwrap();
        assert_eq!(attempts, 2);
    }

    #[test]
    fn busy_stops_after_three_attempts() {
        let mut attempts = 0;
        assert!(retry(|| {
            attempts += 1;
            Err(arboard::Error::ClipboardOccupied)
        })
        .is_err());
        assert_eq!(attempts, 3);
    }
}
