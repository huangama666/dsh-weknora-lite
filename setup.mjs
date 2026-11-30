/** Run one dependency installation at a time, retaining progress across page opens. */
export function createSetup(dependencies, signal = new AbortController().signal) {
  let current
  let pending
  let inspected

  async function inspect() {
    const steps = await Promise.all(dependencies.map(async ({ id, check }) => {
      const ready = await check(signal)
      return { id, state: ready ? 'ready' : 'missing', fraction: ready ? 1 : 0 }
    }))
    inspected = { phase: steps.every(step => step.state === 'ready') ? 'ready' : 'needed', steps }
    return structuredClone(inspected)
  }

  async function install() {
    for (const dependency of dependencies) {
      const step = current.steps.find(entry => entry.id === dependency.id)
      try {
        signal.throwIfAborted()
        if (!await dependency.check(signal)) {
          step.state = 'installing'
          step.fraction = 0
          await dependency.install(fraction => {
            if (Number.isFinite(fraction)) step.fraction = Math.max(step.fraction, Math.min(0.99, fraction))
          }, signal)
          if (!await dependency.check(signal)) throw new Error('Installed dependency is not ready')
        }
        step.state = 'ready'
        step.fraction = 1
      } catch (error) {
        step.state = 'failed'
        step.error = error instanceof Error ? error.message : String(error)
        current.phase = 'failed'
        return
      }
    }
    current.phase = 'ready'
  }

  return {
    async status() {
      if (current?.phase === 'failed' || pending) return structuredClone(current)
      return inspect()
    },
    start() {
      if (pending) return pending
      const previous = current?.steps ?? inspected?.steps ?? []
      const ready = new Set(previous.filter(step => step.state === 'ready').map(step => step.id))
      current = { phase: 'installing', steps: dependencies.map(({ id }) => ({ id, state: ready.has(id) ? 'ready' : 'pending', fraction: ready.has(id) ? 1 : 0 })) }
      pending = install().finally(() => { pending = undefined })
      return pending
    },
  }
}
