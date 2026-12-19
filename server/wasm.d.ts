// Bytes imports (`with { type: "bytes" }`), inlined by Paseo's plugin bundler.
declare module "*.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}
