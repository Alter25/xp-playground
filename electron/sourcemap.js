const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_INDEX = Object.fromEntries([...BASE64].map((char, index) => [char, index]))

function decodeVlq(segment) {
  const values = []
  let shift = 0
  let value = 0

  for (const char of segment) {
    const digit = BASE64_INDEX[char]
    if (digit === undefined) throw new Error(`Invalid source map character: ${char}`)

    const continuation = digit & 32
    value += (digit & 31) << shift

    if (continuation) {
      shift += 5
      continue
    }

    const negative = value & 1
    value >>= 1
    values.push(negative ? -value : value)
    value = 0
    shift = 0
  }

  return values
}

export function createLineMapper(map) {
  let json = map
  if (typeof json === 'string') {
    try { json = JSON.parse(json) } catch { return line => line }
  }
  if (!json?.mappings) return line => line

  const generatedToOriginal = {}
  let sourceLine = 0

  const lines = json.mappings.split(';')
  for (let generatedLine = 0; generatedLine < lines.length; generatedLine++) {
    const segments = lines[generatedLine]
    if (!segments) continue

    for (const segment of segments.split(',')) {
      if (!segment) continue
      const fields = decodeVlq(segment)
      if (fields.length < 4) continue

      sourceLine += fields[2]

      if (generatedToOriginal[generatedLine] === undefined) {
        generatedToOriginal[generatedLine] = sourceLine
      }
    }
  }

  return (generatedLine) => {
    const line = Number(generatedLine)
    if (!Number.isFinite(line)) return null
    const original = generatedToOriginal[Math.trunc(line) - 1]
    return original === undefined ? null : original + 1
  }
}
