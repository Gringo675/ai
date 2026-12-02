import { createStep, createWorkflow } from '@mastra/core/workflows'
import { z } from 'zod'
import { productDescriptionCopywriterAgent } from '../agents/productDescriptionCopywriterAgent'
import { validateProductDescriptionHtml } from '../utils/productDescriptionValidator'

const productDocumentSchema = z.object({
  docNumber: z.string(),
  docName: z.string().default(''),
  docType: z.enum(['stnd', 'rstr']),
  year: z.number().nullable().optional(),
})

const categoryContextSchema = z.object({
  name: z.string().default(''),
  description: z.string().default(''),
  characteristics: z.string().default(''),
})

const productInputSchema = z.object({
  product: z.object({
    id: z.number(),
    name: z.string(),
    alias: z.string(),
    brand: z.string().nullable().default(null),
    description: z.string().default(''),
    characteristics: z.string().default(''),
    props: z.record(z.string(), z.any()).default({}),
  }),
  documents: z.array(productDocumentSchema).default([]),
  category: categoryContextSchema.default({
    name: '',
    description: '',
    characteristics: '',
  }),
})

const storeSchema = z.object({
  product: productInputSchema.shape.product,
  documents: z.array(productDocumentSchema).default([]),
  category: categoryContextSchema,
  generatedDescription: z.string().default(''),
})

const outputSchema = z.object({
  generatedDescription: z.string(),
  judgeVerdict: z.enum(['PASS', 'FAIL']),
  requiredCorrections: z.array(z.string()),
})

const prepareStep = createStep({
  id: 'prepare',
  description: 'Normalizes and sorts product documents (standards first, then GRSI by year descending)',
  inputSchema: productInputSchema,
  outputSchema: storeSchema,
  execute: async ({ inputData }) => {
    const validDocs = (inputData.documents || []).filter(d => (d.docNumber || '').trim().length > 0)

    validDocs.sort((a, b) => {
      if (a.docType === 'stnd' && b.docType !== 'stnd') return -1
      if (a.docType !== 'stnd' && b.docType === 'stnd') return 1
      return (b.year || 0) - (a.year || 0)
    })

    return {
      product: inputData.product,
      documents: validDocs,
      category: inputData.category || { name: '', description: '', characteristics: '' },
      generatedDescription: '',
    }
  },
})

function formatProductInfo(product: z.infer<typeof productInputSchema.shape.product>): string {
  const hasProps = product.props && Object.keys(product.props).length > 0
  const hasCharacteristics = (product.characteristics || '').trim().length > 0
  const hasDescription = (product.description || '').trim().length > 0

  const parts: string[] = [
    '## ДАННЫЕ ЦЕЛЕВОГО ТОВАРА ИЗ КАТАЛОГА',
    `* Наименование: ${product.name}`,
    product.brand ? `* Производитель / Бренд: ${product.brand}` : '',
    hasProps ? `* Свойства каталога:\n${JSON.stringify(product.props, null, 2)}` : '',
    hasCharacteristics
      ? `* Действующие технические характеристики товара (HTML — используйте ключевые параметры, не дублируя таблицу дословно):\n${product.characteristics}`
      : '',
    hasDescription
      ? `* Текущее описание в БД (используйте только как источник полезных фактов о конструкции и применении):\n${product.description}`
      : '',
  ]

  return parts.filter(Boolean).join('\n')
}

function formatCategoryInfo(
  category: z.infer<typeof categoryContextSchema>,
  hasProductCharacteristics: boolean,
): string {
  const parts: string[] = ['## КОНТЕКСТ РОДИТЕЛЬСКОЙ КАТЕГОРИИ']

  if (category.name?.trim()) {
    parts.push(`* Название категории: ${category.name.trim()}`)
  }

  if (category.description?.trim()) {
    parts.push(
      `* Описание категории (фоновый контекст назначения — не копируйте текст дословно и не перечисляйте сторонние модификации):\n${category.description.trim()}`,
    )
  }

  if (!hasProductCharacteristics && category.characteristics?.trim()) {
    parts.push(
      `* Характеристики категории (справочный контекст, т.к. характеристики SKU пусты — не переносите чужие диапазоны и неподтверждённые документы):\n${category.characteristics.trim()}`,
    )
  }

  return parts.length > 1 ? parts.join('\n') : ''
}

function formatDocumentsInfo(documents: z.infer<typeof productDocumentSchema>[]): string {
  const rstrDocs = documents.filter(d => d.docType === 'rstr')

  const grsiBlock =
    rstrDocs.length > 0
      ? `ДА (официальных записей ГРСИ: ${rstrDocs.length}). ВАЖНО: конкретные номера ГРСИ в тексте НЕ указывайте! Обязательно отметьте статус в Государственном реестре СИ, возможность поставки с поверкой и фиксацию сведений во ФГИС «Аршин».`
      : `НЕТ (записи ГРСИ отсутствуют). ВАЖНО: запрещено упоминать статус в Госреестре СИ, поставку с поверкой и ФГИС «Аршин»; обязательно отметьте возможность поставки с калибровкой.`

  return [
    '## МЕТРОЛОГИЧЕСКИЙ СТАТУС ТОВАРА И ОГРАНИЧЕНИЯ ПО НОРМАТИВАМ',
    `* Наличие в Госреестре СИ (ГРСИ): ${grsiBlock}`,
    '* Номера стандартов и реестров (ГОСТ, ОСТ, ТУ, номера ГРСИ): указывать в SEO-описании ЗАПРЕЩЕНО, даже если они присутствуют в характеристиках БД, старом описании или тексте категории.',
  ].join('\n')
}

function buildPromptContext(inputData: z.infer<typeof storeSchema>): string {
  const hasProductCharacteristics = (inputData.product.characteristics || '').trim().length > 0

  return [
    formatProductInfo(inputData.product),
    formatCategoryInfo(inputData.category, hasProductCharacteristics),
    formatDocumentsInfo(inputData.documents),
    'Сформируйте SEO-ориентированное HTML-описание для данного товара в строгом соответствии с Политикой.',
  ]
    .filter(Boolean)
    .join('\n\n---\n\n')
}

function unwrapErrorCause(err: any, depth = 0): any {
  if (!err || typeof err !== 'object' || depth > 5) return err
  if (err.lastError) return unwrapErrorCause(err.lastError, depth + 1)
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    return unwrapErrorCause(err.errors[err.errors.length - 1], depth + 1)
  }
  if (!err.statusCode && !err.status && err.cause && typeof err.cause === 'object') {
    return unwrapErrorCause(err.cause, depth + 1)
  }
  return err
}

function extractConciseDetail(target: any, fallbackErr: any): string {
  let raw = ''

  if (typeof target?.data?.error?.message === 'string') {
    raw = target.data.error.message
  } else if (typeof target?.responseBody === 'string') {
    try {
      const parsed = JSON.parse(target.responseBody)
      if (typeof parsed?.error?.message === 'string') {
        raw = parsed.error.message
      }
    } catch {}
  }

  if (!raw) {
    raw =
      (typeof target?.message === 'string' && target.message) ||
      (typeof fallbackErr?.message === 'string' && fallbackErr.message) ||
      String(fallbackErr || 'Неизвестная ошибка')
  }

  const cleaned = raw
    .replace(/([?&]key=)[^&\s]+/gi, '$1***')
    .replace(/\s+/g, ' ')
    .trim()

  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned
}

/**
 * Преобразует громоздкие ошибки AI SDK / Mastra (APICallError с requestBodyValues/responseBody)
 * в лаконичную ошибку без дампа промпта, заголовков и сырых тел ответа.
 */
export function formatShortModelError(err: unknown): Error {
  const target = unwrapErrorCause(err)

  if (target?.name === 'AbortError' || (err instanceof Error && err.name === 'AbortError')) {
    return new Error('Генерация прервана по запросу отмены')
  }

  const statusCode: number | undefined =
    typeof target?.statusCode === 'number'
      ? target.statusCode
      : typeof target?.status === 'number'
        ? target.status
        : undefined

  const urlMatch = typeof target?.url === 'string' ? target.url.match(/\/models\/([^/:?]+)/) : null
  const modelId = (typeof target?.modelId === 'string' && target.modelId) || urlMatch?.[1] || ''
  const modelPart = modelId ? ` [${modelId}]` : ''

  if (statusCode === 429) {
    return new Error(`Модель недоступна (429)${modelPart}: превышены квоты или лимиты запросов`)
  }

  if (statusCode !== undefined && statusCode >= 500) {
    return new Error(`Модель временно недоступна (${statusCode})${modelPart}: сервис перегружен или не отвечает`)
  }

  const detail = extractConciseDetail(target, err)

  if (statusCode === 404) {
    return new Error(`Модель не найдена (404)${modelPart}${detail ? `: ${detail}` : ''}`)
  }

  if (statusCode === 401 || statusCode === 403) {
    return new Error(`Ошибка доступа к модели (${statusCode})${modelPart}${detail ? `: ${detail}` : ''}`)
  }

  return new Error(`Ошибка модели${statusCode ? ` (${statusCode})` : ''}${modelPart}${detail ? `: ${detail}` : ''}`)
}

const copywriterStep = createStep({
  id: 'copywriter',
  description: 'Generates clean SEO-oriented HTML description for the specific product',
  inputSchema: storeSchema,
  outputSchema: storeSchema,
  execute: async ({ inputData, abortSignal }) => {
    console.log(`[ProductDescription][Copywriter] Generating SEO description HTML for: ${inputData.product.name}`)

    const prompt = buildPromptContext(inputData)

    try {
      const generated = await productDescriptionCopywriterAgent.generate(prompt, {
        abortSignal,
      })

      return {
        ...inputData,
        generatedDescription: generated.text || '',
      }
    } catch (err) {
      const shortError = formatShortModelError(err)
      console.error(`[ProductDescription][Copywriter] ${shortError.message}`)
      throw shortError
    }
  },
})

const validatorStep = createStep({
  id: 'validator',
  description: 'Deterministically validates generated HTML description against SEO and markup policy rules',
  inputSchema: storeSchema,
  outputSchema,
  execute: async ({ inputData }) => {
    const result = validateProductDescriptionHtml(inputData.generatedDescription, inputData.documents, {
      productName: inputData.product.name,
      brand: inputData.product.brand,
      props: inputData.product.props,
      characteristics: inputData.product.characteristics,
      categoryName: inputData.category?.name,
    })

    console.log(
      `[ProductDescription][Validator] Result: ${result.verdict}${
        result.requiredCorrections.length ? ` - ${result.requiredCorrections.join('; ')}` : ''
      }`,
    )

    return {
      generatedDescription: inputData.generatedDescription,
      judgeVerdict: result.verdict,
      requiredCorrections: result.requiredCorrections,
    }
  },
})

export const productDescription = createWorkflow({
  id: 'product-description',
  inputSchema: productInputSchema,
  outputSchema,
  options: {
    onError: (errorInfo: any) => {
      console.error('[ProductDescription] Workflow failed:', errorInfo?.error?.message || errorInfo)
    },
  },
})
  .then(prepareStep)
  .then(copywriterStep)
  .then(validatorStep)
  .commit()
