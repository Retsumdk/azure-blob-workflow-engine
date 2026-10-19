import { describe, test, expect, beforeAll } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { MemoryBlobStore } from "../src/blob/memory.js";
import { LocalBlobStore } from "../src/blob/local.js";
import { BlobStoreError } from "../src/errors.js";
import type { BlobStore } from "../src/types.js";

beforeAll(() => {
  for (const dir of [".blobtest", ".blobtest-atomic", ".blobtest-size", ".blobtest-unsafe"]) {
    rmSync(join(import.meta.dir, dir), { recursive: true, force: true });
  }
});

function suite(make: () => BlobStore, label: string) {
  describe(label, () => {
    test("put + get round-trips binary data", async () => {
      const store = make();
      const data = new Uint8Array([0, 1, 2, 254, 255]);
      const meta = await store.put("k/bin", data);
      expect(meta.key).toBe("k/bin");
      expect(meta.size).toBe(5);
      const blob = await store.get("k/bin");
      expect(blob.data).toEqual(data);
    });

    test("get of a missing key rejects with NOT_FOUND", async () => {
      const store = make();
      try {
        await store.get("nope");
        expect.unreachable();
      } catch (err) {
        expect((err as BlobStoreError).code).toBe("NOT_FOUND");
      }
    });

    test("exists reflects reality", async () => {
      const store = make();
      expect(await store.exists("x")).toBe(false);
      await store.put("x", new TextEncoder().encode("hi"));
      expect(await store.exists("x")).toBe(true);
    });

    test("list prefixes and sorts keys", async () => {
      const store = make();
      await store.put("runs/r1/b.bin", new Uint8Array(1));
      await store.put("runs/r1/a.bin", new Uint8Array(2));
      await store.put("runs/r2/a.bin", new Uint8Array(3));
      const keys = (await store.list("runs/r1/")).map((m) => m.key);
      expect(keys).toEqual(["runs/r1/a.bin", "runs/r1/b.bin"]);
    });

    test("delete removes and reports existence", async () => {
      const store = make();
      await store.put("d", new Uint8Array(1));
      expect(await store.delete("d")).toBe(true);
      expect(await store.delete("d")).toBe(false);
    });
  });
}

suite(() => new MemoryBlobStore(), "MemoryBlobStore");
suite(() => new LocalBlobStore(`${import.meta.dir}/.blobtest`), "LocalBlobStore");

describe("LocalBlobStore specifics", () => {
  test("atomic overwrite replaces prior content", async () => {
    const store = new LocalBlobStore(`${import.meta.dir}/.blobtest-atomic`);
    await store.put("f", new TextEncoder().encode("one"));
    await store.put("f", new TextEncoder().encode("two"));
    const blob = await store.get("f");
    expect(new TextDecoder().decode(blob.data)).toBe("two");
  });

  test("size metadata matches payload", async () => {
    const store = new LocalBlobStore(`${import.meta.dir}/.blobtest-size`);
    const data = new Uint8Array(1234);
    const meta = await store.put("big", data);
    expect(meta.size).toBe(1234);
  });

  test("rejects unsafe keys", async () => {
    const store = new LocalBlobStore(`${import.meta.dir}/.blobtest-unsafe`);
    expect(() => store.sanitizeKey("../escape")).toThrow(/unsafe key/i);
    expect(() => store.sanitizeKey("a//b")).toThrow(/unsafe key/i);
    expect(() => store.sanitizeKey("a/b/c.bin")).not.toThrow();
  });
});
