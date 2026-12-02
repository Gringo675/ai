import { parseDocument, DomUtils } from 'htmlparser2'
import { isTag, isText } from 'domhandler'
import type { AnyNode, Element } from 'domhandler'
import { findDisallowedLatinTokens } from './latinTextValidator'
import type { LatinValidationContext } from './latinTextValidator'

export interface ProductDescriptionValidationResult {
  verdict: 'PASS' | 'FAIL'
  requiredCorrections: string[]
}

export interface ProductDescriptionDocumentInfo {
  docNumber: string
  docName?: string
  docType: 'stnd' | 'rstr'
  year?: number | null
}

export type ProductDescriptionLatinContext = LatinValidationContext

const ALLOWED_TAGS = new Set(['p', 'strong', 'em', 'ul', 'li'])

const BANNED_CLICHE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern: /высок(?:ое|ого|ому|им|ом|ая|ой|ую)\s+качеств[а-яё]*/iu,
    label: 'высокое качество',
  },
  {
    pattern: /широк(?:ий|ого|ому|им|ом)\s+(?:выбор|ассортимент)[а-яё]*/iu,
    label: 'широкий выбор / ассортимент',
  },
  {
    pattern: /индивидуальн[а-яё]+\s+подход[а-яё]*/iu,
    label: 'индивидуальный подход',
  },
  {
    pattern: /незаменим[а-яё]+\s+помощник[а-яё]*/iu,
    label: 'незаменимый помощник',
  },
  {
    pattern: /идеальн[а-яё]+\s+решени[а-яё]*/iu,
    label: 'идеальное решение',
  },
  {
    pattern: /в\s+современн[а-яё]+\s+мир[а-яё]*/iu,
    label: 'в современном мире',
  },
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectElementsWithParents(
  nodes: AnyNode[],
  parent: Element | null = null,
  acc: Array<{ el: Element; parent: Element | null }> = [],
): Array<{ el: Element; parent: Element | null }> {
  for (const node of nodes) {
    if (isTag(node)) {
      acc.push({ el: node, parent })
      if (node.children?.length) {
        collectElementsWithParents(node.children, node, acc)
      }
    }
  }
  return acc
}

/**
 * Детерминированный валидатор SEO-описания товара.
 * Проверяет HTML-разметку, отсутствие запрещённых тегов/атрибутов, объём,
 * запреты (цены, артикулы, номера ГРСИ, неподтверждённые стандарты, штампы)
 * и корректность отражения статуса поверки/калибровки.
 */
export function validateProductDescriptionHtml(
  html: string,
  documents: ProductDescriptionDocumentInfo[] = [],
  latinContext?: ProductDescriptionLatinContext,
): ProductDescriptionValidationResult {
  const errors: string[] = []

  if (!html || typeof html !== 'string' || !html.trim()) {
    return {
      verdict: 'FAIL',
      requiredCorrections: ['Сгенерированное HTML-описание товара пусто'],
    }
  }

  // 1. Проверка на Markdown-разметку
  if (html.includes('```') || /\|[-:]+\|/.test(html) || /^\s*#{1,6}\s+/m.test(html)) {
    errors.push('Обнаружена Markdown-разметка (```, заголовки # или таблицы |---|). Требуется чистый валидный HTML')
  }

  // 2. Проверка баланса разрешённых тегов
  for (const tag of ALLOWED_TAGS) {
    const openRegex = new RegExp(`<${tag}(\\s+[^>]*)?>`, 'gi')
    const closeRegex = new RegExp(`</${tag}\\s*>`, 'gi')
    const openCount = (html.match(openRegex) || []).length
    const closeCount = (html.match(closeRegex) || []).length
    if (openCount !== closeCount) {
      errors.push(
        `Нарушен синтаксис HTML: не совпадает число открывающих (${openCount}) и закрывающих (${closeCount}) тегов <${tag}>`,
      )
    }
  }

  // 3. Парсинг HTML и проверка тегов/атрибутов/структуры
  const dom = parseDocument(html, { lowerCaseTags: true })
  const elements = collectElementsWithParents(dom.children || [])

  const disallowedTags = new Set<string>()
  const tagsWithAttributes = new Set<string>()
  let hasEmptyBlock = false
  let hasInvalidListStructure = false

  for (const { el, parent } of elements) {
    const tagName = el.name.toLowerCase()

    if (!ALLOWED_TAGS.has(tagName)) {
      disallowedTags.add(tagName)
    }

    const attrNames = Object.keys(el.attribs || {})
    if (attrNames.length > 0) {
      tagsWithAttributes.add(`<${tagName}> (${attrNames.join(', ')})`)
    }

    if (tagName === 'li' && (!parent || parent.name.toLowerCase() !== 'ul')) {
      hasInvalidListStructure = true
    }

    if (tagName === 'ul') {
      const elementChildren = (el.children || []).filter(isTag)
      if (elementChildren.length === 0 || elementChildren.some(child => child.name.toLowerCase() !== 'li')) {
        hasInvalidListStructure = true
      }
    }

    if ((tagName === 'p' || tagName === 'li') && !DomUtils.textContent(el).trim()) {
      hasEmptyBlock = true
    }
  }

  if (disallowedTags.size > 0) {
    errors.push(
      `Обнаружены запрещённые HTML-теги: ${Array.from(disallowedTags)
        .map(t => `<${t}>`)
        .join(', ')}. Разрешены только <p>, <strong>, <em>, <ul>, <li>`,
    )
  }

  if (tagsWithAttributes.size > 0) {
    errors.push(
      `Обнаружены запрещённые HTML-атрибуты у тегов: ${Array.from(tagsWithAttributes).join('; ')}. Все теги должны быть без атрибутов`,
    )
  }

  if (hasInvalidListStructure) {
    errors.push('Нарушена структура списка <ul>/<li>: элементы <li> должны находиться строго внутри <ul>')
  }

  if (hasEmptyBlock) {
    errors.push('Обнаружены пустые теги <p> или <li>')
  }

  const hasLooseTopLevelText = (dom.children || []).some(node => isText(node) && node.data.trim().length > 0)
  if (hasLooseTopLevelText) {
    errors.push('Обнаружен текст вне HTML-тегов <p> или <ul>')
  }

  // 4. Проверка объёма и количества структурных блоков
  const paragraphs = elements.filter(({ el }) => el.name.toLowerCase() === 'p')
  const lists = elements.filter(({ el }) => el.name.toLowerCase() === 'ul')
  const totalBlocks = paragraphs.length + lists.length

  if (paragraphs.length < 2) {
    errors.push(`Недостаточный объём: найдено абзацев <p>: ${paragraphs.length}, требуется минимум 2 (оптимально 2–4)`)
  }

  if (totalBlocks > 6) {
    errors.push(
      `Превышен максимальный объём: структурных блоков (<p> + <ul>) — ${totalBlocks}, максимально допустимо 6`,
    )
  }

  const plainText = DomUtils.textContent(dom).replace(/\s+/g, ' ').trim()
  if (plainText.length < 150) {
    errors.push(`Текст описания слишком короткий (${plainText.length} симв., минимум 150)`)
  }

  // 5. Проверка запретов на цены и артикулы
  const pricePattern = /(?:^|[^\p{L}\p{N}])\d[\d\s\u00A0]*(?:[.,]\d+)?\s*(?:₽|руб\.?|рубл(?:ь|я|ей)|р\.)(?=$|[^\p{L}\p{N}])/iu
  if (pricePattern.test(plainText)) {
    errors.push('В описании обнаружено конкретное числовое значение цены (руб./₽), что строго запрещено')
  }

  const skuPattern =
    /(?<![\p{L}\p{N}_])(?:артикул[а-яё]*|sku|партномер[а-яё]*|part\s*number|mpn|каталожн(?:ый|ого|ому|ым|ом)\s+номер[а-яё]*|код[а-яё]*\s+(?:товара|изготовителя))(?![\p{L}\p{N}_])/iu
  if (skuPattern.test(plainText)) {
    errors.push('В описании обнаружено упоминание артикула или каталожного/складского кода товара, что строго запрещено')
  }

  // 6. Проверка запрета номеров ГРСИ/стандартов и соответствия статуса ГРСИ (rstr)
  const rstrDocs = (documents || []).filter(d => d.docType === 'rstr')
  const hasGrsiDocs = rstrDocs.length > 0

  // Проверка конкретных номеров ГРСИ (запрещены в тексте всегда)
  const grsiNumbers = rstrDocs
    .map(d => (d.docNumber || '').replace(/^№\s*/iu, '').trim())
    .filter(Boolean)

  let hasExplicitGrsiNumber = false
  for (const grsiNum of grsiNumbers) {
    const grsiRegex = new RegExp(`(?<!\\d)${escapeRegExp(grsiNum)}(?!\\d)`, 'iu')
    if (grsiRegex.test(plainText)) {
      hasExplicitGrsiNumber = true
      break
    }
  }

  if (!hasExplicitGrsiNumber) {
    const genericGrsiRegex =
      /(?:госреестр[а-яё]*|государственн[а-яё]+\s+реестр[а-яё]*|грси|реестр[а-яё\s]{0,25}(?:си|средств\s+измерений))[^.!?]{0,60}?(?:№\s*)?(?<!\d)(\d{4,6}-\d{2})(?!\d)/iu
    const numeroGrsiRegex = /№\s*(?<!\d)(\d{4,6}-\d{2})(?!\d)/iu
    if (genericGrsiRegex.test(plainText) || numeroGrsiRegex.test(plainText)) {
      hasExplicitGrsiNumber = true
    }
  }

  if (hasExplicitGrsiNumber) {
    errors.push('В описании товара запрещено указывать конкретные номера ГРСИ')
  }

  // Запрещённая формулировка «может быть внесён в ГРСИ»
  if (/может\s+быть\s+внес[её]н[а-яё]*\s+в\s+(?:государственн[а-яё]+\s+|гос)?реестр/iu.test(plainText)) {
    errors.push('Запрещена формулировка «может быть внесён в Госреестр СИ»')
  }

  // Соответствие статуса ГРСИ: поверка + Аршин vs калибровка
  if (hasGrsiDocs) {
    const mentionsRegistry =
      /(?:госреестр[а-яё]*|государственн[а-яё]+\s+реестр[а-яё]*|реестр[а-яё\s]{0,25}(?:си|утвержд[её]нных\s+средств\s+измерений|средств\s+измерений)|грси)/iu.test(
        plainText,
      )
    const mentionsVerification = /(?<![\p{L}\p{N}_])(?:поверк[а-яё]*|поверен[а-яё]*)(?![\p{L}\p{N}_])/iu.test(plainText)
    const mentionsArshin = /аршин/iu.test(plainText)

    if (!mentionsRegistry || !mentionsVerification || !mentionsArshin) {
      const missingParts: string[] = []
      if (!mentionsRegistry) missingParts.push('статус в Госреестре СИ')
      if (!mentionsVerification) missingParts.push('возможность поставки с поверкой')
      if (!mentionsArshin) missingParts.push('фиксацию сведений во ФГИС «Аршин»')
      errors.push(`У товара есть запись ГРСИ, но в тексте не отражены: ${missingParts.join(', ')}`)
    }
  } else {
    const claimsRegistry =
      /(?<!не\s+)(?:внес[её]н[а-яё]*|включ[её]н[а-яё]*|состоит|зарегистрирован[а-яё]*|числится|представлен[а-яё]*)\s+в\s+(?:государственн[а-яё]+\s+|гос)?реестр/iu.test(
        plainText,
      )
    const mentionsArshin = /аршин/iu.test(plainText)
    const positiveVerificationClaim =
      /(?:(?:постав[а-яё]*|комплект[а-яё]*|оформлен[а-яё]*|проведени[а-яё]*|свидетельств[а-яё]*)\s+(?:о\s+|с\s+)?(?:первичн[а-яё]+\s+|периодическ[а-яё]+\s+)?поверк[а-яё]*|(?<!не\s+)подлежит\s+(?:обязательн[а-яё]+\s+)?поверк[а-яё]*)/iu.test(
        plainText,
      )

    if (claimsRegistry || mentionsArshin || positiveVerificationClaim) {
      errors.push(
        'У товара отсутствуют записи ГРСИ: запрещено указывать статус в Госреестре СИ, поставку с поверкой или ФГИС «Аршин»',
      )
    }

    if (!/калибров[а-яё]*/iu.test(plainText)) {
      errors.push('У товара отсутствуют записи ГРСИ: необходимо указать возможность поставки с калибровкой')
    }
  }

  // Запрет упоминания конкретных номеров ГОСТ / ОСТ / ТУ
  const mentionedStandardRegex =
    /(?<![\p{L}\p{N}])(?:[Гг][Оо][Сс][Тт](?:\s+(?:[Рр]|ИСО|ISO|МЭК|EN)){0,2}|ОСТ|ТУ)[\s\-–]*(?:№\s*)?(\d[\d.\-–]*\d|\d+)/gu
  const forbiddenStandards = new Set<string>()
  let stndMatch: RegExpExecArray | null
  while ((stndMatch = mentionedStandardRegex.exec(plainText)) !== null) {
    forbiddenStandards.add(stndMatch[0].trim())
  }

  if (forbiddenStandards.size > 0) {
    errors.push(
      `В SEO-описании запрещено указывать конкретные номера стандартов и ТУ (${Array.from(forbiddenStandards).join(', ')})`,
    )
  }

  // 7. Проверка стилистических запретов и штампов
  const precisionMatches = plainText.match(/прецизионн[а-яё]*/giu) || []
  if (precisionMatches.length > 1) {
    errors.push(`Слово «прецизионный» использовано ${precisionMatches.length} раза (допускается максимум 1 раз)`)
  }

  for (const { pattern, label } of BANNED_CLICHE_PATTERNS) {
    if (pattern.test(plainText)) {
      errors.push(`Обнаружен запрещённый шаблон/штамп: «${label}»`)
    }
  }

  // 8. Проверка на посторонние английские/латинские слова
  const disallowedLatin = findDisallowedLatinTokens(plainText, latinContext)
  if (disallowedLatin.length > 0) {
    errors.push(
      `Обнаружены посторонние английские слова (${disallowedLatin.join(', ')}). Текст должен быть полностью на русском языке`,
    )
  }

  return {
    verdict: errors.length === 0 ? 'PASS' : 'FAIL',
    requiredCorrections: errors,
  }
}
