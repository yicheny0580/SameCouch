import { validateLocal } from './artifacts'

await validateLocal()
console.log(
  'Verified the extension, site permissions, page assets, privacy headers, lab and Worker bundles.',
)
