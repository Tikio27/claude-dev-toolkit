// Test-only module resolver for `node --test`.
//
// Context Guardian's hooks use extensionless relative imports ('./core'),
// the form Claude Code's module loader and its validator (moduleResolution
// "bundler") accept without warnings. Node's ESM resolver requires the file
// extension, so the Node unit tests load the hooks through this hook: when a
// relative specifier fails to resolve, try the same path with `.ts`, then
// `.tsx`. Nothing else changes; production code never loads this file.
import { registerHooks } from 'node:module'

const CANDIDATES = ['.ts', '.tsx']

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../')
      if (!relative || err?.code !== 'ERR_MODULE_NOT_FOUND' || /\.[cm]?[jt]sx?$/.test(specifier)) throw err
      for (const ext of CANDIDATES) {
        try {
          return nextResolve(specifier + ext, context)
        } catch {
          // try the next candidate
        }
      }
      throw err
    }
  },
})
