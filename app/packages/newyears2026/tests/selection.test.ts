import { describe, it, expect } from "vitest";
import { campaign } from "../src/campaign";
import { select } from "../scripts/selection";
import { setupDatabase } from "./database";

describe("private draw", () => {
  it("refuses to draw before the scheduled time even if the system clock is fast", () => {
    const db = setupDatabase();
    try {
      expect(() => select(db.rows, campaign.draw - 1)).toThrow("Draw opens");
      expect(() => select(db.rows, campaign.draw)).toThrow("There are no entries");
      db.rows(
        "INSERT INTO entries(participant,receipt,contact,route,accepted_at,entered_at,rules_version) VALUES('id','0123456789ABCDEF','a@example.com','free',1,2,'v1')",
      );
      const incorrectClock = (sql: string) =>
        db.rows(sql.replaceAll("unixepoch()*1000", String(campaign.draw - 1)));
      expect(() => select(incorrectClock, campaign.draw)).toThrow("No matching draw");
      expect(db.rows("SELECT * FROM draws")).toHaveLength(0);
      expect(() => select(db.rows, campaign.erase)).toThrow("has ended");
    } finally {
      db.close();
    }
  });
  it("persists exactly one winner and reserve order without contact or feedback fields", () => {
    const db = setupDatabase();
    try {
      db.rows("INSERT INTO feedback(message) VALUES ('example')");
      const pool = ["1111111111111111", "2222222222222222", "3333333333333333"];
      for (const [i, id] of pool.entries()) {
        db.rows(
          "INSERT INTO entries(participant,receipt,contact,route,accepted_at,entered_at,rules_version) VALUES(?,?,?,?,?,?,?)",
          [String(i), id, "mail@example.com", i === 1 ? "free" : "activity", 1, 2, "v1"],
        );
      }
      const query = (sql: string) =>
        db.rows(sql.replaceAll("unixepoch()*1000", String(campaign.draw + 100)));
      const a = select(query, campaign.draw);
      const b = select(query, campaign.draw + 5000);
      expect(a).toEqual(b);
      expect([...a.order].sort()).toEqual(pool);
      expect(a.draw.pool_size).toBe(3);
      expect(db.rows("SELECT * FROM draws")).toHaveLength(1);
      expect(JSON.stringify(a)).not.toContain("example");
      db.rows("DELETE FROM entries WHERE participant='2'");
      expect(() => select(query, campaign.draw + 8000)).toThrow("No matching draw");
    } finally {
      db.close();
    }
  });
});
