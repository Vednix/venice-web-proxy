/**
 * Side-effect import for the entry points: loads the settings file
 * (`env.mjs`) into process.env. It must be their first import, before
 * config.mjs reads the environment. Library modules never import it, so
 * tests see only the environment they set.
 */
import { loadEnvFile } from './env.mjs'

loadEnvFile()
