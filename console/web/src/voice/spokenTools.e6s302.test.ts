import { describe, expect, it } from "vitest";
import { spokenToolCalls, withoutToolMarkup } from "./spokenTools";

// his call_e3dcf74d (2 Dec), the House manager's own lines, word for word (his name made neutral)
const RELAY =
  "Yes, I'll pass that to the Team desk now. <relay_to_desk> <desk>team</desk> <words>WhatsApp me the links to the Google Maps on WhatsApp.</words> <note>Sam is at Hilversum station.</note> </relay_to_desk> </｜DSML｜ calls>";
const SWITCH = 'You\'re right, I mixed it up. <switch_to"> <to>desk</to> </switch_to>';
const BYE = "Take care, Sam. <end_call> <reason>Sam said goodbye.</reason> <system__message_to_speak>Take care, Sam.</system__message_to_speak> </end_call>";
const TOOLS = ["relay_to_desk", "switch_to", "posts_by_day", "end_call"];

describe("a tool the voice says instead of calling", () => {
  it("reads each spoken tool of this call with its arguments", () => {
    expect(spokenToolCalls(RELAY, TOOLS)).toEqual([
      { name: "relay_to_desk", args: { desk: "team", words: "WhatsApp me the links to the Google Maps on WhatsApp.", note: "Sam is at Hilversum station." } },
    ]);
    expect(spokenToolCalls(SWITCH, TOOLS)).toEqual([{ name: "switch_to", args: { to: "desk" } }]);
    expect(spokenToolCalls(BYE, TOOLS)).toEqual([{ name: "end_call", args: { reason: "Sam said goodbye." } }]);
    expect(spokenToolCalls(RELAY + " " + BYE, TOOLS).map((c) => c.name)).toEqual(["relay_to_desk", "end_call"]);
  });

  it("never takes a voice tag, plain words or another call's tool for one", () => {
    expect(spokenToolCalls("<Marcus>I'll pass that on.</Marcus>", TOOLS)).toEqual([]);
    expect(spokenToolCalls("I'll relay that to the desk and switch you over.", TOOLS)).toEqual([]);
    expect(spokenToolCalls("<press_card> <button>Done</button> </press_card>", TOOLS)).toEqual([]);
  });

  it("shows his screen the words without the markup", () => {
    expect(withoutToolMarkup(RELAY)).toBe("Yes, I'll pass that to the Team desk now.");
    expect(withoutToolMarkup(SWITCH)).toBe("You're right, I mixed it up.");
    expect(withoutToolMarkup(BYE)).toBe("Take care, Sam.");
  });
});
