//! What the key row, the system keyboard and a hardware keyboard send to a terminal, and the
//! modifiers the key row holds between keys. Control, Option and Shift behave like Shift on the
//! system keyboard: a tap turns one on for the next key, a double tap locks it until it is tapped
//! again, and a tap on one that is on turns it off. The bytes are xterm's, in the modes the
//! terminal asks for.

use std::sync::{Arc, Mutex};

/// A key that is not a character.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Key {
    Escape,
    Tab,
    Return,
    Backspace,
    /// Forward delete, as a hardware keyboard's Delete key sends it.
    ForwardDelete,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Modifier {
    Control,
    /// Option on iOS, Alt on Android: the terminal's Meta.
    Option,
    Shift,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, uniffi::Enum)]
pub enum Latch {
    #[default]
    Off,
    /// On for the next key only.
    On,
    /// On until tapped again.
    Locked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, uniffi::Record)]
pub struct Latches {
    pub control: Latch,
    pub option: Latch,
    pub shift: Latch,
}

impl Latches {
    fn get(&mut self, modifier: Modifier) -> &mut Latch {
        match modifier {
            Modifier::Control => &mut self.control,
            Modifier::Option => &mut self.option,
            Modifier::Shift => &mut self.shift,
        }
    }

    fn held(&self) -> Held {
        Held {
            control: self.control != Latch::Off,
            option: self.option != Latch::Off,
            shift: self.shift != Latch::Off,
        }
    }

    /// The modifiers that were on for one key turn off; locked ones stay.
    fn spend(&mut self) {
        for latch in [&mut self.control, &mut self.option, &mut self.shift] {
            if *latch == Latch::On {
                *latch = Latch::Off;
            }
        }
    }
}

/// Modifiers held on a hardware keyboard with a key. They add to the key row's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, uniffi::Record)]
pub struct Modifiers {
    pub control: bool,
    pub option: bool,
    pub shift: bool,
}

/// The input modes a terminal turns on and off with escape sequences of its own, which change
/// what some keys send.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, uniffi::Record)]
pub struct Modes {
    /// DECCKM: unmodified arrows, Home and End send SS3 sequences, as full-screen programs ask.
    pub application_cursor: bool,
    /// Pasted text comes between the bracketed paste markers, so a shell does not run it as typed.
    pub bracketed_paste: bool,
}

/// The modifiers in effect for one key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct Held {
    control: bool,
    option: bool,
    shift: bool,
}

impl Held {
    fn with(self, modifiers: Modifiers) -> Self {
        Self {
            control: self.control || modifiers.control,
            option: self.option || modifiers.option,
            shift: self.shift || modifiers.shift,
        }
    }
}

#[derive(Debug, Default)]
struct State {
    latches: Latches,
    modes: Modes,
}

/// The key row's modifiers and the terminal's modes, and the bytes each key sends with them. One
/// per input surface; its calls come from the platform's main thread.
#[derive(Debug, Default, uniffi::Object)]
pub struct KeyInput {
    state: Mutex<State>,
}

#[uniffi::export]
impl KeyInput {
    #[uniffi::constructor]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn latches(&self) -> Latches {
        self.lock().latches
    }

    /// The terminal's modes as it last set them. Until then, all off.
    pub fn set_modes(&self, modes: Modes) {
        self.lock().modes = modes;
    }

    /// A single tap on a modifier: off turns on, and on or locked turns off.
    pub fn tap(&self, modifier: Modifier) -> Latches {
        let mut state = self.lock();
        let latch = state.latches.get(modifier);
        *latch = match *latch {
            Latch::Off => Latch::On,
            Latch::On | Latch::Locked => Latch::Off,
        };
        state.latches
    }

    /// The second tap of a double tap, which the platform tells from two taps.
    pub fn double_tap(&self, modifier: Modifier) -> Latches {
        let mut state = self.lock();
        *state.latches.get(modifier) = Latch::Locked;
        state.latches
    }

    /// A key pressed once. The modifiers that were on for it turn off.
    pub fn press(&self, key: Key) -> Vec<u8> {
        self.press_with(key, Modifiers::default())
    }

    /// A key pressed once on a hardware keyboard, with the modifiers held there and the key
    /// row's. The key row's that were on for it turn off.
    pub fn press_with(&self, key: Key, modifiers: Modifiers) -> Vec<u8> {
        let mut state = self.lock();
        let bytes = key_bytes(key, state.latches.held().with(modifiers), state.modes);
        state.latches.spend();
        bytes
    }

    /// A gesture that sends keys again and again while it is held, as the stick repeats arrows
    /// and a held Delete repeats. Each gesture has its own, so two held at once do not share
    /// their modifiers.
    pub fn begin_hold(self: Arc<Self>) -> Arc<Hold> {
        Arc::new(Hold {
            keys: self,
            held: Mutex::new(None),
        })
    }

    /// Text from the system keyboard. A single character takes the modifiers, and a line break is
    /// Return. Longer text, as a keyboard's clipboard, dictation or a suggestion types it, goes as
    /// a paste, so a shell does not run its lines as they come. Either way the modifiers that were
    /// on turn off.
    pub fn type_text(&self, text: String) -> Vec<u8> {
        self.type_with(text, Modifiers::default())
    }

    /// Text from a hardware keyboard's key, with the modifiers held there and the key row's.
    pub fn type_with(&self, text: String, modifiers: Modifiers) -> Vec<u8> {
        let mut state = self.lock();
        let held = state.latches.held().with(modifiers);
        let modes = state.modes;
        state.latches.spend();
        let mut chars = text.chars();
        match (chars.next(), chars.next()) {
            (Some('\n' | '\r'), None) => key_bytes(Key::Return, held, modes),
            (Some(c), None) => char_bytes(c, held),
            _ => paste_bytes(&text, modes),
        }
    }

    /// Text pasted from the clipboard: line breaks as Return, between the bracketed paste markers
    /// when the terminal asks for them. It leaves the modifiers as they are.
    pub fn paste(&self, text: String) -> Vec<u8> {
        let modes = self.lock().modes;
        paste_bytes(&text, modes)
    }
}

/// Pasted text as xterm sends it by default: tabs and line breaks kept, line breaks as Return,
/// and every other control character dropped, so a paste cannot interrupt a program, send
/// escape sequences, or end its own bracket and run what follows.
fn paste_bytes(text: &str, modes: Modes) -> Vec<u8> {
    let text: String = text
        .replace("\r\n", "\r")
        .chars()
        .filter(|&c| matches!(c, '\t' | '\n' | '\r') || !c.is_control())
        .map(|c| if c == '\n' { '\r' } else { c })
        .collect();
    if modes.bracketed_paste {
        format!("{PASTE_START}{text}{PASTE_END}").into_bytes()
    } else {
        text.into_bytes()
    }
}

/// One held gesture's keys. Its first key takes the modifiers that are on, which then turn off
/// for other keys, and every later key of the gesture keeps them. Any modifier turned on while it
/// is held stays on for the next key.
#[derive(Debug, uniffi::Object)]
pub struct Hold {
    keys: Arc<KeyInput>,
    held: Mutex<Option<Held>>,
}

#[uniffi::export]
impl Hold {
    pub fn send(&self, key: Key) -> Vec<u8> {
        let mut state = self.keys.lock();
        let mut held = self
            .held
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let modifiers = *held.get_or_insert_with(|| {
            let modifiers = state.latches.held();
            state.latches.spend();
            modifiers
        });
        key_bytes(key, modifiers, state.modes)
    }
}

impl KeyInput {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

const PASTE_START: &str = "\x1b[200~";
const PASTE_END: &str = "\x1b[201~";

const ESC: u8 = 0x1b;

fn key_bytes(key: Key, held: Held, modes: Modes) -> Vec<u8> {
    let meta = |bytes: &[u8]| {
        let mut out = Vec::with_capacity(bytes.len() + 1);
        if held.option {
            out.push(ESC);
        }
        out.extend_from_slice(bytes);
        out
    };
    // xterm's modifier parameter: 1, plus 1 for Shift, 2 for Alt and 4 for Control.
    let param = 1 + u8::from(held.shift) + 2 * u8::from(held.option) + 4 * u8::from(held.control);
    let csi = |number: &str, last: char| {
        // In application mode an unmodified cursor key is SS3 and its letter.
        if param == 1 && number.is_empty() && modes.application_cursor {
            format!("\x1bO{last}").into_bytes()
        } else if param == 1 {
            format!("\x1b[{number}{last}").into_bytes()
        } else {
            let number = if number.is_empty() { "1" } else { number };
            format!("\x1b[{number};{param}{last}").into_bytes()
        }
    };
    match key {
        Key::Escape => meta(&[ESC]),
        Key::Tab if held.shift => meta(b"\x1b[Z"),
        Key::Tab => meta(b"\t"),
        Key::Return => meta(b"\r"),
        Key::Backspace if held.control => meta(&[0x08]),
        Key::Backspace => meta(&[0x7f]),
        Key::Up => csi("", 'A'),
        Key::Down => csi("", 'B'),
        Key::Right => csi("", 'C'),
        Key::Left => csi("", 'D'),
        Key::Home => csi("", 'H'),
        Key::End => csi("", 'F'),
        Key::ForwardDelete => csi("3", '~'),
        Key::PageUp => csi("5", '~'),
        Key::PageDown => csi("6", '~'),
    }
}

fn char_bytes(c: char, held: Held) -> Vec<u8> {
    let c = if held.shift {
        c.to_ascii_uppercase()
    } else {
        c
    };
    let mut out = Vec::with_capacity(5);
    if held.option {
        out.push(ESC);
    }
    match control_byte(c).filter(|_| held.control) {
        Some(byte) => out.push(byte),
        None => out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
    }
    out
}

/// The byte Control and `c` send, as xterm and most terminals send it.
fn control_byte(c: char) -> Option<u8> {
    match c {
        'a'..='z' | 'A'..='Z' => Some(c as u8 & 0x1f),
        '@' | ' ' | '2' | '`' => Some(0x00),
        '[' | '3' => Some(ESC),
        '\\' | '4' => Some(0x1c),
        ']' | '5' => Some(0x1d),
        '^' | '6' | '~' => Some(0x1e),
        '_' | '7' | '/' | '-' => Some(0x1f),
        '?' | '8' => Some(0x7f),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_modifier_taps_on_for_one_key_and_locks_on_a_double_tap() {
        let keys = KeyInput::new();
        assert_eq!(keys.tap(Modifier::Control).control, Latch::On);
        assert_eq!(keys.type_text("c".into()), [0x03]);
        assert_eq!(keys.latches().control, Latch::Off);

        keys.tap(Modifier::Control);
        assert_eq!(keys.double_tap(Modifier::Control).control, Latch::Locked);
        assert_eq!(keys.type_text("d".into()), [0x04]);
        assert_eq!(keys.press(Key::Backspace), [0x08]);
        assert_eq!(keys.latches().control, Latch::Locked);
        assert_eq!(keys.tap(Modifier::Control).control, Latch::Off);
        assert_eq!(keys.type_text("c".into()), b"c");
    }

    #[test]
    fn a_tap_on_a_modifier_that_is_on_turns_it_off() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Shift);
        assert_eq!(keys.tap(Modifier::Shift).shift, Latch::Off);
        assert_eq!(keys.type_text("a".into()), b"a");
    }

    #[test]
    fn modifiers_apply_to_arrows_and_named_keys() {
        let keys = KeyInput::new();
        assert_eq!(keys.press(Key::Right), b"\x1b[C");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Right), b"\x1b[1;2C");
        keys.tap(Modifier::Control);
        keys.tap(Modifier::Option);
        assert_eq!(keys.press(Key::PageUp), b"\x1b[5;7~");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Tab), b"\x1b[Z");
        keys.tap(Modifier::Option);
        assert_eq!(keys.press(Key::Escape), b"\x1b\x1b");
        assert_eq!(keys.press(Key::Home), b"\x1b[H");
        assert_eq!(keys.press(Key::End), b"\x1b[F");
    }

    #[test]
    fn a_held_key_keeps_its_modifiers_until_it_is_let_go() {
        let keys = Arc::new(KeyInput::new());
        keys.tap(Modifier::Shift);
        let hold = keys.clone().begin_hold();
        assert_eq!(hold.send(Key::Up), b"\x1b[1;2A");
        assert_eq!(hold.send(Key::Up), b"\x1b[1;2A");
        assert_eq!(keys.latches().shift, Latch::Off);
        assert_eq!(keys.clone().begin_hold().send(Key::Up), b"\x1b[A");
    }

    #[test]
    fn characters_take_shift_option_and_control() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Shift);
        assert_eq!(keys.type_text("a".into()), b"A");
        keys.tap(Modifier::Option);
        assert_eq!(keys.type_text("b".into()), b"\x1bb");
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("\\".into()), [0x1c]);
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("é".into()), "é".as_bytes());
        assert_eq!(keys.type_text("\n".into()), b"\r");
    }

    #[test]
    fn application_cursor_mode_sends_ss3_for_unmodified_cursor_keys() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            application_cursor: true,
            ..Modes::default()
        });
        assert_eq!(keys.press(Key::Up), b"\x1bOA");
        assert_eq!(
            Arc::new(KeyInput::new()).begin_hold().send(Key::Left),
            b"\x1b[D"
        );
        assert_eq!(keys.press(Key::Home), b"\x1bOH");
        assert_eq!(keys.press(Key::PageUp), b"\x1b[5~");
        assert_eq!(keys.press(Key::ForwardDelete), b"\x1b[3~");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Up), b"\x1b[1;2A");
    }

    #[test]
    fn a_paste_is_bracketed_when_asked_and_cannot_end_its_own_bracket() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Control);
        assert_eq!(keys.paste("a\r\nb\n".into()), b"a\rb\r");
        assert_eq!(keys.latches().control, Latch::On);
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        assert_eq!(
            keys.paste("ls\x1b[201~\nrm".into()),
            b"\x1b[200~ls[201~\rrm\x1b[201~"
        );
    }

    #[test]
    fn a_paste_drops_control_characters_but_tabs_and_line_breaks() {
        let keys = KeyInput::new();
        assert_eq!(keys.paste("a\tb\x03c\x7f\u{9b}d\r\n".into()), b"a\tbcd\r");
    }

    #[test]
    fn longer_typed_text_is_a_paste() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        assert_eq!(
            keys.type_text("ls\npwd".into()),
            b"\x1b[200~ls\rpwd\x1b[201~"
        );
        assert_eq!(keys.type_text("ls".into()), b"\x1b[200~ls\x1b[201~");
        assert_eq!(keys.type_text("l".into()), b"l");
    }

    #[test]
    fn a_hold_takes_the_modifiers_once_and_keeps_them_for_its_keys() {
        let keys = Arc::new(KeyInput::new());
        keys.tap(Modifier::Control);
        let stick = keys.clone().begin_hold();
        assert_eq!(stick.send(Key::Right), b"\x1b[1;5C");
        // Another key, or another hold, while the stick is held does not take Control too.
        assert_eq!(keys.type_text("c".into()), b"c");
        let delete = keys.clone().begin_hold();
        assert_eq!(delete.send(Key::Backspace), [0x7f]);
        assert_eq!(stick.send(Key::Up), b"\x1b[1;5A");
        // A modifier turned on during the hold stays for the next key.
        keys.tap(Modifier::Shift);
        drop(stick);
        assert_eq!(keys.latches().shift, Latch::On);
    }

    #[test]
    fn hardware_modifiers_add_to_the_key_row_s() {
        let keys = KeyInput::new();
        let control = Modifiers {
            control: true,
            ..Modifiers::default()
        };
        assert_eq!(keys.type_with("c".into(), control), [0x03]);
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press_with(Key::Right, control), b"\x1b[1;6C");
        assert_eq!(keys.latches().shift, Latch::Off);
    }

    #[test]
    fn longer_text_spends_the_modifiers() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("ls -la\n".into()), b"ls -la\r");
        assert_eq!(keys.latches().control, Latch::Off);
    }
}
