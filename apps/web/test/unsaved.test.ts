import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { answerKey, forgetAnswers, useUnsaved } from "@/stores/unsaved";

describe("unsaved text", () => {
  const open = (key: string, saved: string) =>
    renderHook((props: { saved: string }) => useUnsaved(key, props.saved), {
      initialProps: { saved },
    });

  it("is kept while its page is gone, and says when what is saved changed meanwhile", () => {
    const first = open("file:a", "old");
    act(() => first.result.current.set("old and mine"));
    first.unmount();
    const { result, rerender } = open("file:a", "old");
    expect(result.current).toMatchObject({ value: "old and mine", dirty: true, outdated: false });
    expect(open("file:b", "old").result.current).toMatchObject({ value: "old", dirty: false });

    rerender({ saved: "old and theirs" });
    act(() => result.current.set("old and mine too"));
    expect(result.current).toMatchObject({ value: "old and mine too", outdated: true });
    act(() => result.current.drop());
    expect(result.current).toMatchObject({ value: "old and theirs", dirty: false });
  });

  it("keeps what was typed while it was being saved", () => {
    const { result, rerender } = open("file:c", "");
    act(() => result.current.set("one"));
    act(() => result.current.set("one two"));
    rerender({ saved: "one" });
    act(() => result.current.settle("one"));
    expect(result.current).toMatchObject({ value: "one two", dirty: true, outdated: false });
    act(() => result.current.settle("one two"));
    rerender({ saved: "one two" });
    expect(result.current).toMatchObject({ value: "one two", dirty: false });
  });

  it("forgets an answer once its session doesn't wait for one any more", () => {
    const given = open(answerKey("s1", "r1"), "");
    const open2 = open(answerKey("s2", "r2"), "");
    act(() => given.result.current.set("my answer"));
    act(() => open2.result.current.set("still thinking"));
    act(() => forgetAnswers(new Set(["s2"])));
    expect(given.result.current.value).toBe("");
    expect(open2.result.current.value).toBe("still thinking");
    expect(sessionStorage.getItem("codeden.unsaved")).not.toContain("my answer");
  });
});
