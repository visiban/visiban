import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import type { GroupMembership } from "../types";

const getPaged = vi.fn();
vi.mock("../api/groups", () => ({ getGroupMembersPaged: (...a: unknown[]) => getPaged(...a) }));
import { useAccessMembers } from "../components/Group/Access/useAccessMembers";

const TOTAL = 450;
const make = (i: number) => ({ id: i, user: { id: i, username: `u${i}` } }) as unknown as GroupMembership;
const serve = async (_id: number, offset: number, size: number) => ({
  count: TOTAL,
  results: Array.from({ length: Math.max(0, Math.min(size, TOTAL - offset)) }, (_, k) => make(offset + k)),
});

describe("useAccessMembers (#3034)", () => {
  beforeEach(() => { getPaged.mockReset(); getPaged.mockImplementation(serve); });

  it("reloads every loaded row past the server's page cap of 200", async () => {
    const { result } = renderHook(() => useAccessMembers(5, true));
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    for (let n = 1; n <= 7; n++) {
      await act(async () => { result.current.loadMore(); });
      await waitFor(() => expect(result.current.rows).toHaveLength(50 + n * 50));
    }
    expect(result.current.rows).toHaveLength(400);
    getPaged.mockClear();
    await act(async () => { await result.current.reload(); });
    expect(getPaged.mock.calls.map((c) => [c[1], c[2]])).toEqual([[0, 200], [200, 200]]);
    expect(result.current.rows).toHaveLength(400);
    expect(result.current.rows[399].id).toBe(399);
  });

  it("retry after a failed first page reads page one again", async () => {
    getPaged.mockRejectedValueOnce(new Error("down"));
    const { result } = renderHook(() => useAccessMembers(5, true));
    await waitFor(() => expect(result.current.failed).toBe(true));
    await act(async () => { result.current.retry(); });
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    expect(result.current.failed).toBe(false);
  });
});
