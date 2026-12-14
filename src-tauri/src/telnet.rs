// Minimal terminal negotiation. State survives split TCP reads.
const IAC: u8 = 255;
const SB: u8 = 250;
const SE: u8 = 240;
const WILL: u8 = 251;
const WONT: u8 = 252;
const DO: u8 = 253;
const DONT: u8 = 254;
const TERM: u8 = 24;
const NAWS: u8 = 31;
#[derive(Default)]
pub struct Telnet {
    mode: u8,
    sub: Vec<u8>,
    cols: u16,
    rows: u16,
    window: bool,
    term: String,
    cr: bool,
    local: [bool; 32],
    remote: [bool; 32],
}
fn quote(out: &mut Vec<u8>, data: &[u8]) {
    for &b in data {
        out.push(b);
        if b == IAC {
            out.push(IAC)
        }
    }
}
impl Telnet {
    pub fn new(term: &str) -> Self {
        Self {
            term: term.to_string(),
            cols: 100,
            rows: 30,
            ..Self::default()
        }
    }
    pub fn resize(&mut self, cols: u16, rows: u16) -> Vec<u8> {
        self.cols = cols;
        self.rows = rows;
        if !self.window {
            return vec![];
        }
        let mut out = vec![IAC, SB, NAWS];
        quote(&mut out, &cols.to_be_bytes());
        quote(&mut out, &rows.to_be_bytes());
        out.extend([IAC, SE]);
        out
    }
    pub fn encode(data: &[u8]) -> Vec<u8> {
        let mut ret = Vec::new();
        quote(&mut ret, data);
        ret
    }
    pub fn receive(&mut self, bytes: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let mut text = Vec::new();
        let mut answer = Vec::new();
        for &b in bytes {
            match self.mode {
                0 => {
                    if b == IAC {
                        self.mode = IAC
                    } else {
                        if !(self.cr && b == 0) {
                            text.push(b)
                        }
                        self.cr = b == 13;
                    }
                }
                IAC => match b {
                    IAC => {
                        text.push(IAC);
                        self.mode = 0
                    }
                    WILL | WONT | DO | DONT => self.mode = b,
                    SB => {
                        self.sub.clear();
                        self.mode = SB
                    }
                    _ => self.mode = 0,
                },
                WILL | WONT | DO | DONT => {
                    let i = b as usize;
                    match self.mode {
                        WILL if matches!(b, 1 | 3) => {
                            if !self.remote[i] {
                                answer.extend([IAC, DO, b]);
                                self.remote[i] = true
                            }
                        }
                        WILL => answer.extend([IAC, DONT, b]),
                        WONT if i < 32 => self.remote[i] = false,
                        DO if matches!(b, 3 | TERM | NAWS) => {
                            if !self.local[i] {
                                self.local[i] = true;
                                answer.extend([IAC, WILL, b]);
                                if b == NAWS {
                                    self.window = true;
                                    answer.extend(self.resize(self.cols, self.rows))
                                }
                            }
                        }
                        DO => answer.extend([IAC, WONT, b]),
                        DONT if i < 32 => {
                            if self.local[i] {
                                answer.extend([IAC, WONT, b]);
                                self.local[i] = false
                            }
                            if b == NAWS {
                                self.window = false
                            }
                        }
                        _ => {}
                    }
                    self.mode = 0
                }
                SB => {
                    if b == IAC {
                        self.mode = SE
                    } else if self.sub.len() < 128 {
                        self.sub.push(b)
                    }
                }
                SE => {
                    if b == SE {
                        if self.sub == [TERM, 1] && self.local[TERM as usize] {
                            answer.extend([IAC, SB, TERM, 0]);
                            answer.extend(self.term.as_bytes());
                            answer.extend([IAC, SE])
                        }
                        self.mode = 0;
                    } else {
                        if b == IAC && self.sub.len() < 128 {
                            self.sub.push(b)
                        }
                        self.mode = SB
                    }
                }
                _ => self.mode = 0,
            }
        }
        (text, answer)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_packets() {
        let mut t = Telnet::new("vt100");
        assert_eq!(t.receive(&[65, IAC, WILL]).0, b"A");
        assert_eq!(
            t.receive(&[1, IAC, DO, TERM, IAC, SB, TERM, 1, IAC]).1,
            [IAC, DO, 1, IAC, WILL, TERM]
        );
        assert_eq!(t.receive(&[SE]).1, b"\xff\xfa\x18\x00vt100\xff\xf0");
        assert_eq!(
            t.receive(&[IAC, DO, NAWS]).1,
            [IAC, WILL, NAWS, IAC, SB, NAWS, 0, 100, 0, 30, IAC, SE]
        );
        assert_eq!(
            t.resize(255, 24),
            [IAC, SB, NAWS, 0, 255, 255, 0, 24, IAC, SE]
        );
        assert_eq!(
            t.receive(&[IAC, WILL, 42, 13, 0, 65, IAC, IAC]),
            (vec![13, 65, IAC], vec![IAC, DONT, 42])
        );
        assert_eq!(Telnet::encode(&[1, 255]), [1, 255, 255]);
    }
}
