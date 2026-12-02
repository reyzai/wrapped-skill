// Counts keys up to a bound, as the Space-Saving method keeps the heavy hitters of a stream. When the
// counter is full, a new key evicts a key with the lowest count, the oldest of them first. Thus a
// key that a person types often late in the history still gets in. Space-Saving gives the new key
// the evicted count plus one. Here the new key starts at its own count, so no count passes the true
// count, and a key that gets in late can count less than it should.
export class BoundedCounter {
  #maxKeys;
  #countByKey = new Map();
  // Each set keeps its keys in the order that they reached the count, so the first one is the oldest.
  #keysByCount = new Map();
  // A cache of the lowest count, or undefined. A scan finds it again when its set empties.
  #lowestCount;

  constructor(maxKeys) {
    this.#maxKeys = maxKeys;
  }

  get size() {
    return this.#countByKey.size;
  }

  has(key) {
    return this.#countByKey.has(key);
  }

  get(key) {
    return this.#countByKey.get(key);
  }

  // Gives the evicted key, so that a caller can drop what it keeps for that key.
  add(key, amount = 1) {
    const count = this.#countByKey.get(key);
    let evictedKey;

    if (count === undefined && this.#countByKey.size >= this.#maxKeys) {
      evictedKey = this.#evictLowest();
    }

    if (count !== undefined) {
      this.#removeFromCount(key, count);
    }

    this.#setCount(key, (count ?? 0) + amount);

    return evictedKey;
  }

  entries() {
    return this.#countByKey.entries();
  }

  // The counts take few distinct values, so the scan stays short.
  #evictLowest() {
    this.#lowestCount ??= Math.min(...this.#keysByCount.keys());

    const [oldestKey] = this.#keysByCount.get(this.#lowestCount);

    this.#removeFromCount(oldestKey, this.#lowestCount);
    this.#countByKey.delete(oldestKey);

    return oldestKey;
  }

  #removeFromCount(key, count) {
    const keys = this.#keysByCount.get(count);

    keys.delete(key);

    if (keys.size === 0) {
      this.#keysByCount.delete(count);
      this.#lowestCount = count === this.#lowestCount ? undefined : this.#lowestCount;
    }
  }

  #setCount(key, count) {
    const keys = this.#keysByCount.get(count) ?? new Set();

    keys.add(key);
    this.#keysByCount.set(count, keys);
    this.#countByKey.set(key, count);

    if (this.#lowestCount !== undefined) {
      this.#lowestCount = Math.min(this.#lowestCount, count);
    }
  }
}
