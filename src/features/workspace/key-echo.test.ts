import { describe, expect, it } from "vitest";

import { echoed, echoText } from "./key-echo";

const bytes = (text: string) => [...new TextEncoder().encode(text)];

describe("echoText", () => {
  it("shows text as typed and control bytes in caret notation", () => {
    expect(echoText(bytes("ls -la\r"))).toBe("ls -la^M");
    expect(echoText([0x03])).toBe("^C");
    expect(echoText(bytes("\x1b[1;2C"))).toBe("^[[1;2C");
    expect(echoText([0x7f])).toBe("^?");
  });

  it("decodes characters past ASCII", () => {
    expect(echoText(bytes("é→😀"))).toBe("é→😀");
    expect(echoText([0xc3])).toBe("�");
  });
});

describe("echoed", () => {
  it("keeps the latest characters", () => {
    const long = echoed("", bytes("a".repeat(150)));
    expect(echoed(long, bytes("b".repeat(20)))).toBe("a".repeat(140) + "b".repeat(20));
  });

  it("never cuts a character in two", () => {
    const echo = echoed("", bytes("😀" + "a".repeat(159)));
    expect(echoed(echo, bytes("b"))).toBe("a".repeat(159) + "b");
  });
});
