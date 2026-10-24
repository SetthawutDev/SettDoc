"use strict";
// In-process invalidation only: no state, file contents or credentials on this bus.
const listeners = new Set();
function stateChanged() { for (const listener of listeners) { try { listener(); } catch { /* Observers cannot fail a mutation. */ } } }
function subscribeStateChanges(listener) { listeners.add(listener); return () => listeners.delete(listener); }
module.exports = { stateChanged, subscribeStateChanges };
