/** The hash behind hashState and hashState3d: FNV-1a over text and the exact bits of numbers. */
export class Fnv1a {
  // Little-endian on purpose, so the hash is the same on any CPU.
  readonly #view = new DataView(new ArrayBuffer(8));
  #hash = 0x811c9dc5;

  text(value: string): void {
    this.#view.setUint32(0, value.length, true);
    for (let i = 0; i < 4; i++) this.#byte(this.#view.getUint8(i));
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      this.#byte(code);
      this.#byte(code >>> 8);
    }
  }

  numbers(values: readonly number[]): void {
    for (const value of values) {
      this.#view.setFloat64(0, value, true);
      for (let i = 0; i < 8; i++) this.#byte(this.#view.getUint8(i));
    }
  }

  digest(): string {
    return (this.#hash >>> 0).toString(16).padStart(8, "0");
  }

  #byte(value: number): void {
    this.#hash = Math.imul(this.#hash ^ (value & 0xff), 0x01000193);
  }
}
