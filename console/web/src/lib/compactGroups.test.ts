import { describe, expect, it } from "vitest";
import { besideTheirTopic, topicLineAt } from "./compactGroups";

const h = (id: string) => ({ id, compact: { id: "buy-house", topic: "House", page: "http://h/buy-house/", size: 3 } });
describe("E948-S244 cards of one topic sit together", () => {
  it("moves a topic's cards beside its first one and keeps every card", () => {
    const list = [h("a"), { id: "x" }, h("b"), { id: "y" }, h("c")];
    expect(besideTheirTopic(list).map((i) => i.id)).toEqual(["a", "b", "c", "x", "y"]);
  });
  it("draws one line, on the first card of the group, counting the cards this list holds", () => {
    const list = besideTheirTopic([{ id: "x" }, h("a"), h("b")]);
    expect(topicLineAt(list, 0)).toBeUndefined();
    expect(topicLineAt(list, 1)).toEqual({ topic: "House", page: "http://h/buy-house/", count: 2, id: "buy-house" });
    expect(topicLineAt(list, 2)).toBeUndefined();
  });
  it("one card of a group in this list is drawn as any card", () => {
    expect(topicLineAt([h("a"), { id: "x" }], 0)).toBeUndefined();
    const one = [h("a"), { id: "x" }];
    expect(besideTheirTopic(one)).toBe(one);
  });
});
