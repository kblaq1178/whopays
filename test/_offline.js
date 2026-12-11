// Imported first by every test: any network access fails loudly, so `npm test` is provably offline.
globalThis.fetch = async () => {
  throw new Error('Network access is disabled in WhoPays unit tests.');
};
export const reviveBig = (json) => JSON.parse(json, (_, v) => (v && typeof v === 'object' && '$big' in v ? BigInt(v.$big) : v));
