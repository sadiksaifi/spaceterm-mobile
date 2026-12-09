//! What the key row, the system keyboard and a hardware keyboard send to a terminal, and the
//! modifiers the key row holds between keys. Control, Option and Shift behave like Shift on the
//! system keyboard: a tap turns one on for the next key, a double tap locks it until it is tapped
//! again, and a tap on one that is on turns it off. What a key types is a [`Typed`]: a terminal
//! sends it as the key events its Machine encodes in the modes its program asked for, and a
//! surface with no terminal yet reads it as xterm's bytes.

use spaceterm_protocol::pane;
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
pub(crate) struct Held {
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
    pub fn press(&self, key: Key) -> Arc<Typed> {
        self.press_with(key, Modifiers::default())
    }

    /// A key pressed once on a hardware keyboard, with the modifiers held there and the key
    /// row's. The key row's that were on for it turn off.
    pub fn press_with(&self, key: Key, modifiers: Modifiers) -> Arc<Typed> {
        let mut state = self.lock();
        let held = state.latches.held().with(modifiers);
        state.latches.spend();
        Typed::keys(vec![Stroke::Named(key, held)], state.modes)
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
    pub fn type_text(&self, text: String) -> Arc<Typed> {
        self.type_with(text, Modifiers::default())
    }

    /// Text from a hardware keyboard's key, with the modifiers held there and the key row's.
    pub fn type_with(&self, text: String, modifiers: Modifiers) -> Arc<Typed> {
        let mut state = self.lock();
        let held = state.latches.held().with(modifiers);
        let modes = state.modes;
        state.latches.spend();
        let mut chars = text.chars();
        match (chars.next(), chars.next()) {
            (Some('\n' | '\r'), None) => Typed::keys(vec![Stroke::Named(Key::Return, held)], modes),
            (Some(c), None) => Typed::keys(vec![Stroke::Character(c, held)], modes),
            _ => Typed::paste(&text, modes),
        }
    }

    /// Text pasted from the clipboard: line breaks as Return, between the bracketed paste markers
    /// when the terminal asks for them. It leaves the modifiers as they are.
    pub fn paste(&self, text: String) -> Arc<Typed> {
        let modes = self.lock().modes;
        Typed::paste(&text, modes)
    }

    /// Text an input method composed and committed, as Desktop sends it: exactly its characters,
    /// with no modifiers and not as a paste. It leaves the modifiers as they are.
    pub fn commit(&self, text: String) -> Arc<Typed> {
        let modes = self.lock().modes;
        Arc::new(Typed {
            typing: Typing::Commit(text),
            modes,
        })
    }
}

/// What one key, typed text or paste comes to. A terminal sends it as key events, which its
/// Machine encodes in the modes the program asked for; [`Typed::bytes`] encodes it as xterm does
/// in the modes the key input was last told.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Object)]
pub struct Typed {
    typing: Typing,
    modes: Modes,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Typing {
    Keys(Vec<Stroke>),
    /// Text to paste, with only the control characters a paste keeps: see `clean_paste`.
    Paste(String),
    /// An input method's committed text.
    Commit(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stroke {
    Named(Key, Held),
    Character(char, Held),
}

/// What a terminal sends for a [`Typed`].
#[derive(Debug, Clone)]
pub(crate) enum Wire {
    Keys(Vec<pane::Key>),
    /// Nothing to send when empty.
    Paste(String),
}

#[uniffi::export]
impl Typed {
    /// The bytes xterm sends for it, for a surface with no terminal to send it to.
    pub fn bytes(&self) -> Vec<u8> {
        match &self.typing {
            Typing::Keys(strokes) => strokes
                .iter()
                .flat_map(|stroke| match *stroke {
                    Stroke::Named(key, held) => key_bytes(key, held, self.modes),
                    Stroke::Character(c, held) => char_bytes(c, held),
                })
                .collect(),
            Typing::Paste(text) if self.modes.bracketed_paste => {
                format!("{PASTE_START}{text}{PASTE_END}").into_bytes()
            }
            Typing::Paste(text) | Typing::Commit(text) => text.clone().into_bytes(),
        }
    }
}

impl Typed {
    fn keys(strokes: Vec<Stroke>, modes: Modes) -> Arc<Self> {
        Arc::new(Self {
            typing: Typing::Keys(strokes),
            modes,
        })
    }

    fn paste(text: &str, modes: Modes) -> Arc<Self> {
        Arc::new(Self {
            typing: Typing::Paste(clean_paste(text)),
            modes,
        })
    }

    /// Text this device pastes itself rather than from a key, as the paths of attached files.
    /// A terminal sends a paste whatever its modes, so they stay off.
    pub(crate) fn pasted(text: &str) -> Arc<Self> {
        Self::paste(text, Modes::default())
    }

    /// The key events or paste a terminal sends for it.
    pub(crate) fn wire(&self) -> Wire {
        match &self.typing {
            Typing::Keys(strokes) => Wire::Keys(
                strokes
                    .iter()
                    .flat_map(stroke_keys)
                    .flat_map(pressed_and_released)
                    .collect(),
            ),
            Typing::Paste(text) => Wire::Paste(text.clone()),
            Typing::Commit(text) => Wire::Keys(commit_keys(text)),
        }
    }
}

/// Pasted text as xterm sends it by default: tabs and line breaks kept, line breaks as Return,
/// and every other control character dropped, so a paste cannot interrupt a program, send
/// escape sequences, or end its own bracket and run what follows.
fn clean_paste(text: &str) -> String {
    text.replace("\r\n", "\r")
        .chars()
        .filter(|&c| matches!(c, '\t' | '\n' | '\r') || !c.is_control())
        .map(|c| if c == '\n' { '\r' } else { c })
        .collect()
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
    pub fn send(&self, key: Key) -> Arc<Typed> {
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
        Typed::keys(vec![Stroke::Named(key, modifiers)], state.modes)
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

/// Bits of [`pane::Key::modifiers`], as SpaceTerm Core reads them.
mod modifier_bits {
    pub const SHIFT: u16 = 1;
    pub const ALT: u16 = 1 << 1;
    pub const CONTROL: u16 = 1 << 2;
}

/// The physical key numbers SpaceTerm Core reads in [`pane::Key::physical`]: libghostty's, which
/// follow the W3C's key codes for a US layout.
mod physical {
    pub const BACKQUOTE: u32 = 1;
    pub const BACKSLASH: u32 = 2;
    pub const BRACKET_LEFT: u32 = 3;
    pub const BRACKET_RIGHT: u32 = 4;
    pub const COMMA: u32 = 5;
    pub const DIGIT_0: u32 = 6;
    pub const EQUAL: u32 = 16;
    pub const A: u32 = 20;
    pub const MINUS: u32 = 46;
    pub const PERIOD: u32 = 47;
    pub const QUOTE: u32 = 48;
    pub const SEMICOLON: u32 = 49;
    pub const SLASH: u32 = 50;
    pub const BACKSPACE: u32 = 53;
    pub const ENTER: u32 = 58;
    pub const SPACE: u32 = 63;
    pub const TAB: u32 = 64;
    pub const DELETE: u32 = 68;
    pub const END: u32 = 69;
    pub const HOME: u32 = 71;
    pub const PAGE_DOWN: u32 = 73;
    pub const PAGE_UP: u32 = 74;
    pub const ARROW_DOWN: u32 = 75;
    pub const ARROW_LEFT: u32 = 76;
    pub const ARROW_RIGHT: u32 = 77;
    pub const ARROW_UP: u32 = 78;
    pub const ESCAPE: u32 = 120;
}

fn bits(held: Held) -> u16 {
    let mut bits = 0;
    if held.shift {
        bits |= modifier_bits::SHIFT;
    }
    if held.option {
        bits |= modifier_bits::ALT;
    }
    if held.control {
        bits |= modifier_bits::CONTROL;
    }
    bits
}

/// libghostty's action for a key going up. 0 is a press.
const RELEASE: u8 = 2;

fn key_event(physical: u32, logical: &str, modifiers: u16) -> pane::Key {
    pane::Key {
        physical,
        action: 0,
        logical: logical.to_owned(),
        text: None,
        unshifted: None,
        modifiers,
        consumed: 0,
        // Option is the terminal's Meta on this device: see `Modifier::Option`.
        option_as_alt: true,
    }
}

/// A key down, then up, as a tap is. A program that hears releases otherwise holds the key down
/// for good. Typed text has no key to release.
fn pressed_and_released(key: pane::Key) -> Vec<pane::Key> {
    if key.physical == 0 {
        return vec![key];
    }
    let release = pane::Key {
        action: RELEASE,
        text: None,
        ..key.clone()
    };
    vec![key, release]
}

/// Text as typed, which the Machine turns into the keys that type it.
fn text_event(text: String) -> pane::Key {
    pane::Key {
        text: Some(text),
        ..key_event(0, "text-input", 0)
    }
}

/// Committed text as Desktop's input method sends it: text events of at most the bytes one key
/// carries, split between characters.
fn commit_keys(text: &str) -> Vec<pane::Key> {
    let mut keys = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(pane::MAX_KEY_TEXT_BYTES);
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        keys.push(pane::Key {
            text: Some(rest[..end].to_owned()),
            ..key_event(0, "input-method-commit", 0)
        });
        rest = &rest[end..];
    }
    keys
}

/// The key events for one stroke.
fn stroke_keys(stroke: &Stroke) -> Vec<pane::Key> {
    match *stroke {
        Stroke::Named(key, held) => {
            let (physical, logical) = match key {
                Key::Escape => (physical::ESCAPE, "escape"),
                Key::Tab => (physical::TAB, "tab"),
                Key::Return => (physical::ENTER, "enter"),
                Key::Backspace => (physical::BACKSPACE, "backspace"),
                Key::ForwardDelete => (physical::DELETE, "delete"),
                Key::Up => (physical::ARROW_UP, "arrowup"),
                Key::Down => (physical::ARROW_DOWN, "arrowdown"),
                Key::Left => (physical::ARROW_LEFT, "arrowleft"),
                Key::Right => (physical::ARROW_RIGHT, "arrowright"),
                Key::Home => (physical::HOME, "home"),
                Key::End => (physical::END, "end"),
                Key::PageUp => (physical::PAGE_UP, "pageup"),
                Key::PageDown => (physical::PAGE_DOWN, "pagedown"),
            };
            vec![key_event(physical, logical, bits(held))]
        }
        Stroke::Character(c, held) => character_keys(c, held),
    }
}

/// A character typed with the modifiers held, as the US key that types it with its text, so the
/// Machine encodes it as the terminal asks. A character no such key types goes as text.
fn character_keys(c: char, held: Held) -> Vec<pane::Key> {
    let c = if held.shift {
        c.to_ascii_uppercase()
    } else {
        c
    };
    let Some((physical, base, shifted)) = us_key(c) else {
        let mut keys = Vec::new();
        // A character no key types takes Option as Meta, as a terminal sends it: Escape first.
        if held.option && !held.control {
            keys.push(key_event(physical::ESCAPE, "escape", 0));
        }
        keys.push(text_event(c.to_string()));
        return keys;
    };
    let modifiers = bits(Held {
        shift: shifted,
        ..held
    });
    // The text stays with Control too: libghostty makes the control character from it.
    vec![pane::Key {
        text: Some(c.to_string()),
        unshifted: Some(base),
        consumed: if shifted && !held.control {
            modifier_bits::SHIFT
        } else {
            0
        },
        ..key_event(physical, &base.to_string(), modifiers)
    }]
}

/// The key on a US layout that types `c`, the character it types unshifted, and whether `c`
/// takes Shift.
fn us_key(c: char) -> Option<(u32, char, bool)> {
    const SHIFTED_DIGITS: &str = ")!@#$%^&*(";
    const PUNCTUATION: [(char, char, u32); 11] = [
        ('`', '~', physical::BACKQUOTE),
        ('\\', '|', physical::BACKSLASH),
        ('[', '{', physical::BRACKET_LEFT),
        (']', '}', physical::BRACKET_RIGHT),
        (',', '<', physical::COMMA),
        ('=', '+', physical::EQUAL),
        ('-', '_', physical::MINUS),
        ('.', '>', physical::PERIOD),
        ('\'', '"', physical::QUOTE),
        (';', ':', physical::SEMICOLON),
        ('/', '?', physical::SLASH),
    ];
    match c {
        'a'..='z' => Some((physical::A + u32::from(c) - u32::from('a'), c, false)),
        'A'..='Z' => Some((
            physical::A + u32::from(c) - u32::from('A'),
            c.to_ascii_lowercase(),
            true,
        )),
        '0'..='9' => Some((physical::DIGIT_0 + u32::from(c) - u32::from('0'), c, false)),
        ' ' => Some((physical::SPACE, ' ', false)),
        _ => {
            if let Some(digit) = SHIFTED_DIGITS.find(c) {
                let digit = u32::try_from(digit).ok()?;
                return Some((
                    physical::DIGIT_0 + digit,
                    char::from_digit(digit, 10)?,
                    true,
                ));
            }
            PUNCTUATION.iter().find_map(|&(base, shifted, physical)| {
                if c == base {
                    Some((physical, base, false))
                } else if c == shifted {
                    Some((physical, base, true))
                } else {
                    None
                }
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_modifier_taps_on_for_one_key_and_locks_on_a_double_tap() {
        let keys = KeyInput::new();
        assert_eq!(keys.tap(Modifier::Control).control, Latch::On);
        assert_eq!(keys.type_text("c".into()).bytes(), [0x03]);
        assert_eq!(keys.latches().control, Latch::Off);

        keys.tap(Modifier::Control);
        assert_eq!(keys.double_tap(Modifier::Control).control, Latch::Locked);
        assert_eq!(keys.type_text("d".into()).bytes(), [0x04]);
        assert_eq!(keys.press(Key::Backspace).bytes(), [0x08]);
        assert_eq!(keys.latches().control, Latch::Locked);
        assert_eq!(keys.tap(Modifier::Control).control, Latch::Off);
        assert_eq!(keys.type_text("c".into()).bytes(), b"c");
    }

    #[test]
    fn a_tap_on_a_modifier_that_is_on_turns_it_off() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Shift);
        assert_eq!(keys.tap(Modifier::Shift).shift, Latch::Off);
        assert_eq!(keys.type_text("a".into()).bytes(), b"a");
    }

    #[test]
    fn modifiers_apply_to_arrows_and_named_keys() {
        let keys = KeyInput::new();
        assert_eq!(keys.press(Key::Right).bytes(), b"\x1b[C");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Right).bytes(), b"\x1b[1;2C");
        keys.tap(Modifier::Control);
        keys.tap(Modifier::Option);
        assert_eq!(keys.press(Key::PageUp).bytes(), b"\x1b[5;7~");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Tab).bytes(), b"\x1b[Z");
        keys.tap(Modifier::Option);
        assert_eq!(keys.press(Key::Escape).bytes(), b"\x1b\x1b");
        assert_eq!(keys.press(Key::Home).bytes(), b"\x1b[H");
        assert_eq!(keys.press(Key::End).bytes(), b"\x1b[F");
    }

    #[test]
    fn a_held_key_keeps_its_modifiers_until_it_is_let_go() {
        let keys = Arc::new(KeyInput::new());
        keys.tap(Modifier::Shift);
        let hold = keys.clone().begin_hold();
        assert_eq!(hold.send(Key::Up).bytes(), b"\x1b[1;2A");
        assert_eq!(hold.send(Key::Up).bytes(), b"\x1b[1;2A");
        assert_eq!(keys.latches().shift, Latch::Off);
        assert_eq!(keys.clone().begin_hold().send(Key::Up).bytes(), b"\x1b[A");
    }

    #[test]
    fn characters_take_shift_option_and_control() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Shift);
        assert_eq!(keys.type_text("a".into()).bytes(), b"A");
        keys.tap(Modifier::Option);
        assert_eq!(keys.type_text("b".into()).bytes(), b"\x1bb");
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("\\".into()).bytes(), [0x1c]);
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("é".into()).bytes(), "é".as_bytes());
        assert_eq!(keys.type_text("\n".into()).bytes(), b"\r");
    }

    #[test]
    fn application_cursor_mode_sends_ss3_for_unmodified_cursor_keys() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            application_cursor: true,
            ..Modes::default()
        });
        assert_eq!(keys.press(Key::Up).bytes(), b"\x1bOA");
        assert_eq!(
            Arc::new(KeyInput::new())
                .begin_hold()
                .send(Key::Left)
                .bytes(),
            b"\x1b[D"
        );
        assert_eq!(keys.press(Key::Home).bytes(), b"\x1bOH");
        assert_eq!(keys.press(Key::PageUp).bytes(), b"\x1b[5~");
        assert_eq!(keys.press(Key::ForwardDelete).bytes(), b"\x1b[3~");
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press(Key::Up).bytes(), b"\x1b[1;2A");
    }

    #[test]
    fn a_paste_is_bracketed_when_asked_and_cannot_end_its_own_bracket() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Control);
        assert_eq!(keys.paste("a\r\nb\n".into()).bytes(), b"a\rb\r");
        assert_eq!(keys.latches().control, Latch::On);
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        assert_eq!(
            keys.paste("ls\x1b[201~\nrm".into()).bytes(),
            b"\x1b[200~ls[201~\rrm\x1b[201~"
        );
    }

    #[test]
    fn a_paste_drops_control_characters_but_tabs_and_line_breaks() {
        let keys = KeyInput::new();
        assert_eq!(
            keys.paste("a\tb\x03c\x7f\u{9b}d\r\n".into()).bytes(),
            b"a\tbcd\r"
        );
    }

    #[test]
    fn longer_typed_text_is_a_paste() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        assert_eq!(
            keys.type_text("ls\npwd".into()).bytes(),
            b"\x1b[200~ls\rpwd\x1b[201~"
        );
        assert_eq!(keys.type_text("ls".into()).bytes(), b"\x1b[200~ls\x1b[201~");
        assert_eq!(keys.type_text("l".into()).bytes(), b"l");
    }

    #[test]
    fn a_hold_takes_the_modifiers_once_and_keeps_them_for_its_keys() {
        let keys = Arc::new(KeyInput::new());
        keys.tap(Modifier::Control);
        let stick = keys.clone().begin_hold();
        assert_eq!(stick.send(Key::Right).bytes(), b"\x1b[1;5C");
        // Another key, or another hold, while the stick is held does not take Control too.
        assert_eq!(keys.type_text("c".into()).bytes(), b"c");
        let delete = keys.clone().begin_hold();
        assert_eq!(delete.send(Key::Backspace).bytes(), [0x7f]);
        assert_eq!(stick.send(Key::Up).bytes(), b"\x1b[1;5A");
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
        assert_eq!(keys.type_with("c".into(), control).bytes(), [0x03]);
        keys.tap(Modifier::Shift);
        assert_eq!(keys.press_with(Key::Right, control).bytes(), b"\x1b[1;6C");
        assert_eq!(keys.latches().shift, Latch::Off);
    }

    #[test]
    fn longer_text_spends_the_modifiers() {
        let keys = KeyInput::new();
        keys.tap(Modifier::Control);
        assert_eq!(keys.type_text("ls -la\n".into()).bytes(), b"ls -la\r");
        assert_eq!(keys.latches().control, Latch::Off);
    }

    /// The pressed keys as the test reads them: physical key, logical key, text and modifiers.
    fn events(typed: &Typed) -> Vec<(u32, String, Option<String>, u16)> {
        match typed.wire() {
            Wire::Keys(keys) => keys
                .into_iter()
                .filter(|key| key.action == 0)
                .map(|key| (key.physical, key.logical, key.text, key.modifiers))
                .collect(),
            Wire::Paste(text) => panic!("a paste of {text:?}"),
        }
    }

    #[test]
    fn a_terminal_gets_named_keys_with_their_modifiers_whatever_the_modes() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            application_cursor: true,
            bracketed_paste: true,
        });
        keys.tap(Modifier::Shift);
        // libghostty's ArrowUp, with Shift's bit.
        assert_eq!(
            events(&keys.press(Key::Up)),
            [(78, "arrowup".to_owned(), None, 1)]
        );
        assert_eq!(
            events(&keys.press(Key::ForwardDelete)),
            [(68, "delete".to_owned(), None, 0)]
        );
    }

    #[test]
    fn control_and_option_go_with_the_key_that_types_the_character() {
        let keys = KeyInput::new();
        // The text stays, as a hardware keyboard gives it: libghostty makes the control
        // character from it.
        keys.tap(Modifier::Control);
        assert_eq!(
            events(&keys.type_text("c".into())),
            [(22, "c".to_owned(), Some("c".to_owned()), 4)]
        );
        keys.tap(Modifier::Control);
        assert_eq!(
            events(&keys.type_text("\\".into())),
            [(2, "\\".to_owned(), Some("\\".to_owned()), 4)]
        );
        // Without its text, libghostty has no control character for Control, Shift and Slash.
        keys.tap(Modifier::Control);
        assert_eq!(
            events(&keys.type_text("?".into())),
            [(50, "/".to_owned(), Some("?".to_owned()), 5)]
        );
        keys.tap(Modifier::Option);
        assert_eq!(
            events(&keys.type_text("b".into())),
            [(21, "b".to_owned(), Some("b".to_owned()), 2)]
        );
        // `?` is Shift and Slash.
        keys.tap(Modifier::Option);
        assert_eq!(
            events(&keys.type_text("?".into())),
            [(50, "/".to_owned(), Some("?".to_owned()), 3)]
        );
    }

    #[test]
    fn a_character_no_key_types_is_text_and_takes_option_as_escape() {
        let keys = KeyInput::new();
        let text = |text: &str| (0, "text-input".to_owned(), Some(text.to_owned()), 0);
        assert_eq!(events(&keys.type_text("é".into())), [text("é")]);
        // A character a key types goes as that key, which a program that hears keys can bind.
        assert_eq!(
            events(&keys.type_text("a".into())),
            [(20, "a".to_owned(), Some("a".to_owned()), 0)]
        );
        keys.tap(Modifier::Option);
        assert_eq!(
            events(&keys.type_text("é".into())),
            [(120, "escape".to_owned(), None, 0), text("é")]
        );
        keys.tap(Modifier::Shift);
        assert_eq!(
            events(&keys.type_text("a".into())),
            [(20, "a".to_owned(), Some("A".to_owned()), 1)]
        );
    }

    #[test]
    fn committed_text_goes_exactly_as_typed_and_leaves_the_modifiers_on() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        keys.tap(Modifier::Control);
        let committed = keys.commit("日本語".into());
        assert_eq!(committed.bytes(), "日本語".as_bytes());
        assert_eq!(
            events(&committed),
            [(0, "input-method-commit".into(), Some("日本語".into()), 0)]
        );
        // Control waits for the next key, as it does through a paste.
        assert_eq!(keys.latches().control, Latch::On);

        // A commit longer than one key carries goes as several, split between characters.
        let long = "語".repeat(pane::MAX_KEY_TEXT_BYTES);
        let texts: Vec<_> = events(&keys.commit(long.clone()))
            .into_iter()
            .map(|(_, _, text, _)| text.unwrap())
            .collect();
        assert!(
            texts
                .iter()
                .all(|text| text.len() <= pane::MAX_KEY_TEXT_BYTES)
        );
        assert_eq!(texts.concat(), long);
    }

    #[test]
    fn a_terminal_gets_a_paste_as_cleaned_text_without_its_brackets() {
        let keys = KeyInput::new();
        keys.set_modes(Modes {
            bracketed_paste: true,
            ..Modes::default()
        });
        let Wire::Paste(text) = keys.paste("ls\x1b[201~\nrm\r\n".into()).wire() else {
            panic!("a paste was keys");
        };
        assert_eq!(text, "ls[201~\rrm\r");
    }

    #[test]
    fn a_program_that_hears_releases_hears_each_key_go_up_after_it_goes_down() {
        let keys = KeyInput::new();
        let actions = |typed: Arc<Typed>| match typed.wire() {
            Wire::Keys(keys) => keys
                .into_iter()
                .map(|key| (key.physical, key.action, key.text, key.modifiers))
                .collect::<Vec<_>>(),
            Wire::Paste(text) => panic!("a paste of {text:?}"),
        };
        keys.tap(Modifier::Control);
        let mut sent = actions(keys.type_text("c".into()));
        sent.extend(actions(keys.type_text("é".into())));
        // libghostty's actions: 0 a press, 2 a release, which carries no text. Typed text has no
        // key to release.
        assert_eq!(
            sent,
            [
                (22, 0, Some("c".to_owned()), 4),
                (22, 2, None, 4),
                (0, 0, Some("é".to_owned()), 0),
            ]
        );
    }
}
