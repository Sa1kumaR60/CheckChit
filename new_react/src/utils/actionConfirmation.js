export function confirmSensitiveAction() {
  return new Promise((resolve,reject) => window.dispatchEvent(new CustomEvent('confirm-sensitive-action', { detail:{ resolve,reject } })));
}
