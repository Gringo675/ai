import { existsSync, readFileSync } from 'fs'
import { createGoogleAdaptiveAgent } from './googleAdaptiveAgent'

const getPrompt = (file: string) => {
  const p1 = `./src/mastra/public/prompts/${file}`
  const p2 = `./prompts/${file}`
  return readFileSync(existsSync(p1) ? p1 : p2, 'utf-8')
}

export const productDescriptionCopywriterAgent = createGoogleAdaptiveAgent({
  id: 'product-description-copywriter-agent',
  name: 'Product Description Copywriter Agent',
  description: 'SEO technical copywriter for generating clean HTML descriptions for individual measuring tool products',
  model: [
    // { model: 'google/gemini-4-hydrogen', maxRetries: 0 },
    { model: 'google/gemini-3.8-flash', maxRetries: 0 },
    // { model: 'google/gemini-3.6-flash', maxRetries: 0 },
  ],
  instructions: () => {
    return [getPrompt('productDescriptionCopywriter.md'), getPrompt('productDescriptionPolicy.md')].join('\n\n---\n\n')
  },
  defaultOptions: {
    providerOptions: {
      google: {
        thinkingConfig: {
          thinkingLevel: 'low',
        },
      },
    },
  },
})
