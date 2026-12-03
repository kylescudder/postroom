// Web, one serial worker (including its advisory lock), and one sequential
// maintenance client use six of the runtime role's eight connections.
export function connectionBudget(
  role = process.env.POSTROOM_ROLE,
  entrypoint = process.argv[1] || ''
) {
  if (/(?:^|\/)server\/(?:accept|migrate)\.ts$/.test(entrypoint)) return 1
  if (role === 'worker' || /(?:^|\/)server\/worker\.ts$/.test(entrypoint))
    return 2
  return 3
}
