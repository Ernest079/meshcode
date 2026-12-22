// @ts-check
/** A message to the editor (the parent frame). @param {Record<string, unknown>} msg @param {Transferable[]} [transfer] */
export const send = (msg, transfer = []) => parent.postMessage(msg, '*', transfer);
