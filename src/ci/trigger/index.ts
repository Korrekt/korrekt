/**
 * Starting a run from a push, and from a pull request.
 *
 * `post_receive` is best effort and already happened: the objects are stored and the refs
 * moved. A pipeline that cannot be read, parsed or queued must therefore never fail the
 * push — it is logged and the push stands. That is the opposite of the hook's own rule
 * (fail closed), and deliberately so: there is nothing left to refuse.
 */

export * from "./pull";
export * from "./push";
