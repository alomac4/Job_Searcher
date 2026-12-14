// Executable specification ONLY. No SDK, filesystem, encryption, native API or network.
// Atomic durable writes and shared locking below are ASSUMPTIONS of this model,
// not implementations of Windows durability, security or cross-process locking.
const binding = Object.freeze({ profile: 'synthetic-profile', subject: 'synthetic-subject' });
const copy = value => structuredClone(value);
const result = (status, reason) => ({ status, reason });
const matches = value => value?.profile === binding.profile && value?.subject === binding.subject;
const counter = value => Number.isSafeInteger(value) && value >= 0;

export class SyntheticTransactionStoreModel {
  #image;
  #tail = Promise.resolve();
  constructor(image = { binding, generation: 0, successor: 0, sharing: true, fence: false, journal: null }) {
    this.#image = copy(image);
  }
  // Synthetic crash/restart image only. Never accepts or holds credential material.
  snapshot() { return copy(this.#image); }
  #valid() {
    const s = this.#image;
    return s !== null && typeof s === 'object' && matches(s.binding) && counter(s.generation) && counter(s.successor) &&
      typeof s.sharing === 'boolean' && typeof s.fence === 'boolean' &&
      (s.journal === null || (s.journal && matches(s.journal.binding) && counter(s.journal.generation) &&
        counter(s.journal.previous) && (s.journal.next === null || s.journal.next === s.journal.previous + 1)));
  }
  async #locked(operation) {
    const prior = this.#tail;
    let release;
    this.#tail = new Promise(resolve => { release = resolve; });
    await prior;
    try { return await operation(); } finally { release(); }
  }
  read() {
    if (!this.#valid()) return result('blocked', 'invalid-state');
    if (this.#image.fence) return result('blocked', 'disconnect-intent');
    if (this.#image.journal) return result('blocked', 'recovery-required');
    if (!this.#image.sharing) return result('blocked', 'disconnected');
    return { status: 'ready', generation: this.#image.generation, successor: this.#image.successor };
  }
  // Each call represents a different client of the SAME assumed shared boundary.
  // beforeWork models a barrier; publish is deliberately after a final fence check.
  async work(publish, beforeWork = async () => {}) {
    return this.#locked(async () => {
      if (this.read().status !== 'ready') return result('blocked', 'not-ready');
      await beforeWork();
      if (this.read().status !== 'ready') return result('blocked', 'not-ready');
      try { await publish(); } catch { return result('blocked', 'provider-failed'); }
      // Withhold completed output if disconnect arrived while provider work ran.
      return this.read().status === 'ready' ? result('completed', 'synthetic-only') : result('blocked', 'not-ready');
    });
  }
  async rotate(expectedGeneration, provider, fault = '') {
    return this.#locked(async () => {
      if (this.read().status !== 'ready') return result('not-committed', 'not-ready');
      const s = this.#image;
      if (s.generation !== expectedGeneration) return result('not-committed', 'stale-generation');
      if (fault === 'prepare') return result('not-committed', 'intent-not-durable');
      // Persist uncertainty BEFORE the request: a crash may occur after rotation
      // remotely but before any response/journal can be saved. Never replay old state.
      s.journal = { binding: copy(binding), generation: s.generation, previous: s.successor, next: null };
      let next;
      try { next = await provider(s.successor); } catch { return result('recovery-required', 'rotation-unconfirmed'); }
      if (next !== s.successor + 1 || fault === 'response') return result('recovery-required', 'rotation-unconfirmed');
      if (fault === 'journal') return result('recovery-required', 'successor-not-durable');
      s.journal.next = next;
      if (fault === 'replace') return result('recovery-required', 'commit-unconfirmed');
      s.successor = next; s.generation++;
      if (fault === 'validate') return result('recovery-required', 'commit-unconfirmed');
      s.journal = null;
      return s.fence ? result('committed', 'output-withheld') : result('committed', 'synthetic-only');
    });
  }
  async recover() {
    return this.#locked(async () => {
      if (!this.#valid()) return result('recovery-required', 'invalid-state');
      const s = this.#image; const j = s.journal;
      if (!j) return result('not-committed', 'nothing-to-recover');
      if (j.next === null) return result('recovery-required', 'reauthorization-required');
      if (s.generation === j.generation && s.successor === j.previous) {
        s.successor = j.next; s.generation++;
      } else if (s.generation !== j.generation + 1 || s.successor !== j.next) {
        return result('recovery-required', 'generation-mismatch');
      }
      s.journal = null;
      return result('committed', s.fence ? 'disconnect-intent-retained' : 'successor-recovered');
    });
  }
  async disconnect(revoke, fault = '') {
    // Separate atomic control-slot persistence is an assumed primitive. A real
    // store must prove it cannot be lost/overwritten by a credential transaction.
    if (!this.#valid()) return { local: 'recovery-required', remote: 'not-attempted' };
    if (fault === 'fence') return { local: 'not-committed', remote: 'not-attempted' };
    this.#image.fence = true;
    if (fault === 'after-fence') return { local: 'recovery-required', remote: 'not-attempted' };
    return this.#locked(async () => {
      const s = this.#image;
      if (!this.#valid() || s.journal) return { local: 'recovery-required', remote: 'not-attempted' };
      if (!s.sharing) return { local: 'committed', remote: 'not-attempted' };
      let remote = 'unconfirmed';
      try { if (await revoke(s.successor) === true) remote = 'confirmed'; } catch { /* Fixed outcome only. */ }
      if (fault === 'cleanup') return { local: 'recovery-required', remote };
      s.sharing = false; s.generation++;
      return { local: 'committed', remote };
    });
  }
}