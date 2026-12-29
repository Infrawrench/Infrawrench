import { afterEach, expect, it, vi } from "vitest";
import {
  accountNeedsGateway,
  accountNeedsSession,
  markAccountRequiresGateway,
  resetAccountRuntimeCacheForTests,
} from "../runtime/account-runtime";

const { execute, set, realtimeEnabled } = vi.hoisted(() => ({
  execute: vi.fn(),
  set: vi.fn(() => ({ where: vi.fn() })),
  realtimeEnabled: vi.fn(() => false),
}));

vi.mock("../db/client", () => ({ db: { execute, update: () => ({ set }) } }));
vi.mock("../realtime/client", () => ({ realtimeEnabled }));

afterEach(() => {
  resetAccountRuntimeCacheForTests();
  vi.clearAllMocks();
});

it("routes gateway-only requests without releasing the scheduler's inventory lease", async () => {
  execute.mockResolvedValueOnce([{ needs: false, session: false }]);
  expect(await accountNeedsGateway("acc_1")).toBe(false);
  await markAccountRequiresGateway("acc_1", "ssh2");
  expect(set).toHaveBeenCalledWith({ requiresGateway: true, gatewayReason: "ssh2" });
  expect(await accountNeedsGateway("acc_1")).toBe(true);
  expect(await accountNeedsSession("acc_1")).toBe(false);
  expect(execute).toHaveBeenCalledTimes(1);
});

it.each([true, false])("routes bastion accounts with realtime enabled = %s", async (relay) => {
  execute.mockResolvedValueOnce([{ needs: true, session: true }]);
  realtimeEnabled.mockReturnValueOnce(relay);
  expect(await accountNeedsGateway("acc_1")).toBe(true);
  expect(await accountNeedsSession("acc_1")).toBe(!relay);
  expect(execute).toHaveBeenCalledTimes(1);
});
