import { parseDocument, DomUtils } from 'htmlparser2'

export interface LatinValidationContext {
  productName?: string
  brand?: string | null
  props?: Record<string, any>
  characteristics?: string
  categoryName?: string
}

const LATIN_TOKEN_REGEX = /(?<![\p{L}\p{N}_])[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?![\p{L}\p{N}_])/gu

const CASE_SENSITIVE_TECH_TOKENS = new Set([
  'Ra',
  'Rz',
  'Rq',
  'Rt',
  'Ry',
  'Rm',
  'Rmax',
  'Sm',
  'Tp',
  'HRC',
  'HRA',
  'HRB',
  'HRD',
  'HRE',
  'HRF',
  'HRG',
  'HB',
  'HBW',
  'HV',
  'HS',
  'pH',
  'dB',
  'dBA',
  'dBC',
  'ON',
  'OFF',
  'GO',
  'NO-GO',
  'MIN',
  'MAX',
  'AVG',
  'SET',
  'HOLD',
  'ZERO',
  'ABS',
  'INC',
  'CAL',
  'TOL',
  'OK',
  'NG',
  'DATA',
  'UNIT',
  'MODE',
  'RESET',
  'ORIGIN',
  'PRESET',
  'AC',
  'DC',
  'VAC',
  'VDC',
  'RMS',
  'PC',
  'SS',
  'Cr',
  'Ni',
  'Ti',
  'Al',
  'Fe',
  'Cu',
  'Zn',
  'Mo',
  'Co',
  'WC',
  'TiN',
  'TiAlN',
  'DLC',
  'PTFE',
  'PEEK',
  'PVDF',
  'POM',
  'PVC',
])

const CASE_INSENSITIVE_TECH_TOKENS = new Set([
  'usb',
  'usb-c',
  'type-c',
  'rs-232',
  'rs232',
  'rs-485',
  'rs485',
  'uart',
  'spi',
  'i2c',
  'ttl',
  'wi-fi',
  'wifi',
  'bluetooth',
  'ble',
  'nfc',
  'rfid',
  'lcd',
  'led',
  'oled',
  'tft',
  'ips',
  'cr2032',
  'cr2025',
  'cr1220',
  'cr2450',
  'lr44',
  'sr44',
  'aa',
  'aaa',
  'li-ion',
  'ni-mh',
  'nicd',
  'cnc',
  'cad',
  'cam',
  'bim',
  'spc',
  'oem',
  'odm',
  'iso',
  'din',
  'en',
  'astm',
  'asme',
  'ansi',
  'iec',
  'jis',
  'ce',
  'rohs',
  'reach',
  'eac',
  'fcc',
  'ul',
  'mm',
  'cm',
  'dm',
  'km',
  'mkm',
  'um',
  'nm',
  'mg',
  'kg',
  'ml',
  'hz',
  'khz',
  'mhz',
  'ghz',
  'mv',
  'kv',
  'ma',
  'kw',
  'mw',
  'pa',
  'kpa',
  'mpa',
  'gpa',
  'bar',
  'mbar',
  'psi',
  'lux',
  'lx',
  'lm',
  'cd',
  'rad',
  'mrad',
  'deg',
  'ms',
  'us',
  'ns',
  'ah',
  'mah',
  'wh',
  'csv',
  'xls',
  'xlsx',
  'pdf',
  'txt',
  'dxf',
  'step',
  'stp',
])

const LOWERCASE_SINGLE_VARS = new Set(['a', 'b', 'c', 'd', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'])

function collectStringsFromValue(val: unknown, out: string[]): void {
  if (typeof val === 'string') {
    if (val.trim()) out.push(val)
    return
  }
  if (Array.isArray(val)) {
    for (const item of val) collectStringsFromValue(item, out)
    return
  }
  if (val && typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (k.trim()) out.push(k)
      collectStringsFromValue(v, out)
    }
  }
}

function buildAllowedLatinSet(context?: LatinValidationContext): Set<string> {
  const allowed = new Set<string>()
  if (!context) return allowed

  const sources: string[] = []
  if (context.productName) sources.push(context.productName)
  if (context.brand) sources.push(context.brand)
  if (context.categoryName) sources.push(context.categoryName)
  if (context.props) collectStringsFromValue(context.props, sources)
  if (context.characteristics) {
    const charDom = parseDocument(context.characteristics, { lowerCaseTags: true })
    const charText = DomUtils.textContent(charDom)
    if (charText.trim()) sources.push(charText)
  }

  for (const src of sources) {
    const matches = src.match(LATIN_TOKEN_REGEX) || []
    for (const token of matches) {
      allowed.add(token.toLowerCase())
    }
  }

  return allowed
}

function isSingleLatinSegmentAllowed(token: string, dynamicAllowed: Set<string>): boolean {
  if (dynamicAllowed.has(token.toLowerCase())) return true
  if (token.length === 1) {
    return /^[A-Z]$/.test(token) || LOWERCASE_SINGLE_VARS.has(token)
  }
  if (/^[A-Za-z]\d{1,4}$/.test(token)) return true
  if (/^(?:II|III|IV|VI|VII|VIII|IX|XI|XII)$/.test(token)) return true
  if (/^IP[0-9X]{2}[A-Z]?$/i.test(token)) return true
  if (CASE_SENSITIVE_TECH_TOKENS.has(token)) return true
  if (CASE_INSENSITIVE_TECH_TOKENS.has(token.toLowerCase())) return true
  return false
}

function isAllowedLatinToken(token: string, dynamicAllowed: Set<string>): boolean {
  if (isSingleLatinSegmentAllowed(token, dynamicAllowed)) return true

  if (token.includes('-')) {
    const parts = token.split('-')
    const hasAlphaPart = parts.some(p => /[A-Za-z]/.test(p))
    if (
      hasAlphaPart &&
      parts.every(part => /^\d+$/.test(part) || isSingleLatinSegmentAllowed(part, dynamicAllowed))
    ) {
      return true
    }
  }

  return false
}

/**
 * Возвращает список посторонних английских/латинских слов в тексте,
 * не входящих в белый список технических обозначений и контекст товара.
 */
export function findDisallowedLatinTokens(plainText: string, context?: LatinValidationContext): string[] {
  const dynamicAllowed = buildAllowedLatinSet(context)
  const latinMatches = plainText.match(LATIN_TOKEN_REGEX) || []
  const disallowed = new Set<string>()

  for (const token of latinMatches) {
    if (!isAllowedLatinToken(token, dynamicAllowed)) {
      disallowed.add(token)
    }
  }

  return Array.from(disallowed)
}
