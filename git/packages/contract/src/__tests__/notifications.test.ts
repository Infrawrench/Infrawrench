import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  GIT_NOTIFICATION_KINDS,
  GIT_NOTIFICATION_UNSUBSCRIBE_PATH,
} from "@infrawrench/client-core";
import {
  NOTIFICATIONS_UNSUBSCRIBE_PATH,
  NOTIFICATION_KINDS,
  NotificationSettings,
  NotificationSettingsUpdate,
} from "../index";

describe("notification settings", () => {
  it("has a setting for each kind the forge mails, and no other", () => {
    expect(NOTIFICATION_KINDS).toEqual(GIT_NOTIFICATION_KINDS);
    expect(Object.keys(NotificationSettings.fields.kinds.fields)).toEqual([
      ...GIT_NOTIFICATION_KINDS,
    ]);
    // A change can name every one of them.
    const all = Object.fromEntries(GIT_NOTIFICATION_KINDS.map((kind) => [kind, false]));
    expect(Schema.decodeUnknownSync(NotificationSettingsUpdate)({ kinds: all })).toEqual({
      kinds: all,
    });
  });

  it("takes a change to one thing and leaves the rest", () => {
    const decode = Schema.decodeUnknownSync(NotificationSettingsUpdate);
    expect(decode({})).toEqual({});
    expect(decode({ email: false })).toEqual({ email: false });
    expect(decode({ kinds: { comment: false } })).toEqual({ kinds: { comment: false } });
    expect(() => decode({ kinds: { comment: "no" } })).toThrow();
  });

  it("names the unsubscribe path the mail is signed for", () => {
    // `urls.ts` imports nothing, so the Worker's router does not load
    // client-core at startup: the two are held equal here.
    expect(NOTIFICATIONS_UNSUBSCRIBE_PATH).toBe(GIT_NOTIFICATION_UNSUBSCRIBE_PATH);
  });
});
