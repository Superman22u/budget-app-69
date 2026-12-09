import { createRequire } from 'node:module'
import { HttpError } from '../http.ts'
import { emptyHealthDocument, parseCoopReceipt, parseReceiptText, parseSwica } from './documents.ts'
import { parseMoneySpreadsheet, parseMoneyText, parseRaiffeisen, parseUbsAccountPdf, parseUbsVisaPdf } from './money.ts'
import { readReceiptPhoto, readReceiptSpan } from './ocr.ts'
import { parsePhotoReceipt } from './photoReceipt.ts'
import { decodeText } from './text.ts'
import type { ParsedFile } from './types.ts'

const require = createRequire(import.meta.url)
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (data: Buffer) => Promise<{ text: string }>

async function pdfText(buffer: Buffer): Promise<string> {
  const result = await pdfParse(buffer)
  return result.text || ''
}

async function pdfLayout(buffer: Buffer): Promise<string> {
  const PDFJS = require('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js') as {
    disableWorker: boolean
    getDocument: (data: Buffer) => Promise<{ numPages: number; destroy: () => void; getPage: (page: number) => Promise<{ getTextContent: () => Promise<{ items: { str: string; transform: number[] }[] }> }> }>
  }
  PDFJS.disableWorker = true
  const doc = await PDFJS.getDocument(buffer)
  const pages: string[] = []
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
    const page = await doc.getPage(pageNo)
    const content = await page.getTextContent()
    const rows = new Map<number, { x: number; str: string }[]>()
    for (const item of content.items) {
      if (!item.str) continue
      const y = Math.round(item.transform[5])
      const key = [...rows.keys()].find((row) => Math.abs(row - y) <= 2) ?? y
      rows.set(key, [...(rows.get(key) || []), { x: item.transform[4], str: item.str }])
    }
    const lines = [...rows.keys()].sort((left, right) => right - left).map((key) => {
      const cells = rows.get(key)!.sort((left, right) => left.x - right.x)
      let line = ''
      let previous = 0
      for (const cell of cells) {
        line += !line ? cell.str : `${cell.x - previous > 12 ? '\t' : ' '}${cell.str}`
        previous = cell.x
      }
      return line
    })
    pages.push(lines.join('\n'))
  }
  doc.destroy()
  return pages.join('\n')
}

export async function parseUpload(filename: string, buffer: Buffer, expect?: string): Promise<ParsedFile> {
  const extension = filename.toLowerCase().split('.').pop() || ''
  if (extension === 'pdf') return parsePdf(buffer, expect)
  if (extension === 'xls' || extension === 'xlsx') {
    try {
      return parseMoneySpreadsheet(buffer)
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'Could not read the spreadsheet')
    }
  }
  if (extension === 'jpg' || extension === 'jpeg' || extension === 'png' || extension === 'webp') {
    if (expect !== 'receipt') throw new HttpError(400, 'Photos can be imported on the Receipts page.')
    try {
      let text = await readReceiptPhoto(buffer)
      if (/ochsner/i.test(text)) {
        const band = await readReceiptSpan(buffer, 0.2, 0.36)
        if (band.trim()) text = `${text}\n${band}`
      }
      return parsePhotoReceipt(text)
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'Could not read the photo')
    }
  }
  if (extension === 'csv' || extension === 'txt' || extension === '') {
    try {
      return parseMoneyText(decodeText(buffer))
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'Could not read the file')
    }
  }
  throw new HttpError(400, 'Use a CSV, Excel, PDF, or a photo of a receipt.')
}

function embeddedJpegs(buffer: Buffer): Buffer[] {
  const images: Buffer[] = []
  const startMark = Buffer.from([0xff, 0xd8, 0xff])
  const endMark = Buffer.from([0xff, 0xd9])
  let start = buffer.indexOf(startMark)
  while (start >= 0 && images.length < 4) {
    const end = buffer.indexOf(endMark, start + 3)
    if (end < 0) break
    const image = buffer.subarray(start, end + 2)
    if (image.length > 8000) images.push(Buffer.from(image))
    start = buffer.indexOf(startMark, end + 2)
  }
  return images.sort((left, right) => right.length - left.length)
}

async function parsePdf(buffer: Buffer, expect?: string): Promise<ParsedFile> {
  const text = await pdfText(buffer)
  const readable = text.replace(/\s+/g, ' ').trim()
  if (readable.length < 40) {
    if (expect === 'healthcare') return emptyHealthDocument('This PDF has no readable text. It was stored so you can type the bill in.')
    if (expect === 'receipt') {
      for (const image of embeddedJpegs(buffer)) {
        try {
          const photoText = await readReceiptPhoto(image)
          if (photoText.trim().length < 40) continue
          const parsed = parsePhotoReceipt(photoText)
          if (parsed.receipts[0].items.length || parsed.receipts[0].totalAmount != null) return parsed
        } catch {
          continue
        }
      }
      return parseReceiptText(text)
    }
    throw new HttpError(400, 'This PDF has no readable text. Bank and card PDFs from UBS are easier as CSV. Scans belong on Healthcare or Receipts.')
  }
  if (/leistungsabrechnung|swica gesundheitsorganisation/i.test(text)) return parseSwica(text)
  if (/coop/i.test(text) && /menge/i.test(text) && /preis/i.test(text)) return parseCoopReceipt(await pdfLayout(buffer))
  if (/genossenschaft migros|artikelbezeichnung/i.test(text)) return parseReceiptText(text)
  if (/raiffeisen/i.test(text) && /belastung|gutschrift|kontoauszug/i.test(text)) return parseRaiffeisen(text)
  if (/total kartenbuchungen|kreditkarten/i.test(text) && /buchungstext|einkauf/i.test(text)) return parseUbsVisaPdf(text)
  if (/ubs/i.test(text) && /kontobewegungen/i.test(text)) return parseUbsAccountPdf(text)
  if (expect === 'healthcare') {
    const parsed = parseSwica(text)
    if (parsed.documents.length && parsed.documents[0].referenceNo) return parsed
    return emptyHealthDocument('Stored the PDF. The layout was not a SWICA statement, so fill in the amounts yourself.')
  }
  if (expect === 'receipt') return parseReceiptText(text)
  throw new HttpError(400, 'Could not tell which bank, card, healthcare, or receipt export this PDF is.')
}
