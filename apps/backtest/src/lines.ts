import { closeSync, openSync, readSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

// Line files of any size, in chunks: a JavaScript string ends at about 512 MB, and a full run's
// signals files reach that.

/** Writes each line plus a newline, about `chunkChars` characters at a time. */
export function writeLines(path: string, lines: Iterable<string>, chunkChars = 1 << 20): void {
  const fd = openSync(path, 'w');
  try {
    let chunk: string[] = [];
    let chars = 0;
    const flush = () => {
      // On a file descriptor this writes on from the current position, all of it.
      if (chunk.length > 0) writeFileSync(fd, `${chunk.join('\n')}\n`);
      chunk = [];
      chars = 0;
    };
    for (const line of lines) {
      chunk.push(line);
      chars += line.length + 1;
      if (chars >= chunkChars) flush();
    }
    flush();
  } finally {
    closeSync(fd);
  }
}

/** The lines of a UTF-8 file, read `chunkBytes` at a time. */
export function* readLines(path: string, chunkBytes = 1 << 20): Generator<string> {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(chunkBytes);
    // Holds back a character whose bytes are split between two chunks.
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) {
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop()!;
      yield* parts;
    }
    rest += decoder.end();
    if (rest !== '') yield rest;
  } finally {
    closeSync(fd);
  }
}
