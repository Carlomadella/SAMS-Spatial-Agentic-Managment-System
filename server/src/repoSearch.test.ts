import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { filesFromTarball, SEARCH_MAX_RESULTS, searchFiles } from "./repoSearch";

// Doc «Strumenti degli agenti» 28/11, D2.1: per trovare «dove è usato getRoomById» un
// agente doveva leggere file per file e finiva i passi. La ricerca di GitHub guarda solo
// il branch principale, quindi si scarica l'archivio del branch del task e si cerca qui.

/** Un header tar (ustar) di 512 byte. */
function header(name: string, size: number, type = "0"): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  h.fill(" ", 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

function entry(name: string, data: string | Buffer, type = "0"): Buffer {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header(name, body.length, type), body, pad]);
}

function tarball(entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

describe("filesFromTarball", () => {
  it("legge i file e toglie la cartella radice che mette GitHub", () => {
    const tgz = tarball([
      entry("pax_global_header", "52 comment=abc\n", "g"),
      entry("o-r-abc/", "", "5"),
      entry("o-r-abc/src/a.ts", "const x = 1;\n"),
      entry("o-r-abc/README.md", "# Titolo\n"),
    ]);
    const files = filesFromTarball(tgz);
    expect(files.map((f) => f.path)).toEqual(["src/a.ts", "README.md"]);
    expect(files[0]!.text).toBe("const x = 1;\n");
  });

  it("usa il nome lungo dell'header pax", () => {
    const long = `o-r-abc/${"cartella/".repeat(15)}file.ts`;
    const rec = `path=${long}\n`;
    const len = String(rec.length + String(rec.length).length + 1);
    const tgz = tarball([entry("PaxHeader", `${len} ${rec}`, "x"), entry("o-r-abc/troncato", "ok\n")]);
    expect(filesFromTarball(tgz)[0]!.path).toBe(`${"cartella/".repeat(15)}file.ts`);
  });

  it("salta i file binari e quelli troppo grandi", () => {
    const tgz = tarball([
      entry("o-r-abc/logo.png", Buffer.from([0x89, 0x50, 0x00, 0x01])),
      entry("o-r-abc/enorme.txt", "a".repeat(1_100_000)),
      entry("o-r-abc/ok.ts", "ok\n"),
    ]);
    expect(filesFromTarball(tgz).map((f) => f.path)).toEqual(["ok.ts"]);
  });
});

describe("searchFiles", () => {
  const files = [
    { path: "server/src/roomService.ts", text: "export function getRoomById(id) {\n  return db.get(id);\n}\nconst x = GETROOMBYID;\n" },
    { path: "client/src/api.ts", text: "import { getRoomById } from '../server';\n" },
    { path: "README.md", text: "Nessun risultato qui\n" },
  ];

  it("trova il testo in tutti i file, con percorso e numero di riga, senza distinguere maiuscole", () => {
    const out = searchFiles(files, "getRoomById");
    expect(out).toContain("server/src/roomService.ts:1: export function getRoomById(id) {");
    expect(out).toContain("server/src/roomService.ts:4: const x = GETROOMBYID;");
    expect(out).toContain("client/src/api.ts:1: import { getRoomById } from '../server';");
    expect(out).toMatch(/3 righe in 2 file/);
  });

  it("si può limitare a una cartella", () => {
    const out = searchFiles(files, "getRoomById", "client/");
    expect(out).toContain("client/src/api.ts:1");
    expect(out).not.toContain("roomService");
  });

  it("dice quando non trova nulla", () => {
    expect(searchFiles(files, "nonEsiste")).toBe('Nessun risultato per "nonEsiste".');
  });

  it("si ferma al tetto e dice quanti risultati ha tralasciato", () => {
    const many = [{ path: "a.ts", text: "x\n".repeat(SEARCH_MAX_RESULTS + 15) }];
    const out = searchFiles(many, "x");
    expect(out.split("\n").filter((l) => l.startsWith("a.ts:"))).toHaveLength(SEARCH_MAX_RESULTS);
    expect(out).toMatch(/altre 15 righe non mostrate/);
  });

  it("accorcia le righe lunghissime (es. file minificati)", () => {
    const out = searchFiles([{ path: "m.js", text: `${"a".repeat(1000)}trova${"b".repeat(1000)}\n` }], "trova");
    expect(out.length).toBeLessThan(600);
  });
});
