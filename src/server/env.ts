import dotenv from 'dotenv'
import { existsSync } from 'node:fs'

dotenv.config()
if (process.env.NODE_ENV !== 'production' && existsSync('.env.local')) {
  dotenv.config({ path: '.env.local', override: true })
}
