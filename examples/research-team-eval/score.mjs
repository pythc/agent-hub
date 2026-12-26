import { readFileSync } from 'node:fs'
import { summarize } from './protocol.mjs'

const files = process.argv.slice(2)
if (!files.length) throw Error('Usage: node score.mjs FILE.json [FILE.json ...]')
const rows = files.flatMap(file => JSON.parse(readFileSync(file, 'utf8')))
console.log(JSON.stringify(summarize(rows), null, 2))
