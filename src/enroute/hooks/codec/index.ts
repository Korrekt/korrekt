/**
 * Decoding for Enroute's hook contract.
 *
 * The `.proto` files in `proto/` stay the source of truth for field numbers,
 * but nothing parses them at runtime: `wire.ts` reads the proto3 encoding
 * directly. That keeps the runtime dependency count at one (Hono) and
 * introduces no codegen step, per D14/D15.
 *
 * Decoding happens only after the signature has been verified, so the input is
 * from a party we trust. It is still decoded against the schema rather than
 * sniffed, so a contract change surfaces as an error instead of as a silently
 * empty field.
 */

export {
  type AccessName,
  type AuthorizeCall,
  type HookCall,
  type HookHeader,
  type ReceiveCall,
  type RefCommand,
  type VisibleRefsCall,
} from "./types";
export { decodeHookRequest } from "./decode";
export {
  EMPTY_HOOK_RESPONSE,
  type Denial,
  type Judgement,
  encodeAuthorizeDenied,
  encodeAuthorizeGranted,
  encodePostReceiveResponse,
  encodePreReceiveResponse,
  encodeVisibleRefsResponse,
} from "./encode";
