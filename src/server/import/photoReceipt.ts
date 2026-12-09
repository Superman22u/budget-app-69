import { round2 } from '../http.ts'
import type { ParsedItem, ParsedReceipt, ParsedReceipts } from './types.ts'

const photoNote = 'Read from a photo. Please check the items, the weight, and the total.'

function normalizeLine(line: string): string {
  return line
    .replace(/(\d),(\d{2})(?!\d)/g, '$1.$2')
    .replace(/(\d):(\d{2})(?!\d)/g, '$1.$2')
    .replace(/(\d\.\d{2})0(?=\D|$)/g, '$1')
    .replace(/[|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function moneyValues(line: string): number[] {
  const values: number[] = []
  const pattern = /(^|[^\d])(-?\d+\.\d{2})(-)?(?!\d)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(line))) {
    let value = Number(match[2])
    if (match[3]) value = -Math.abs(value)
    if (Number.isFinite(value)) values.push(round2(value))
  }
  return values
}

function skipLine(line: string): boolean {
  return /mwst|total\b|summe|erhalten|buchung|kreditkarte|mastercard|maestro|\bvisa\b|\bamex\b|twint|\bdatum\b|\bzeit\b|tel\.|telefon|www\.|https?:|danke|dank für|wiedersehen|rabatt|bezeichnung|\bbetrag\b|\bartikel\b|che-\d|\bbarcode\b|\bkasse\b|bediener|account type|contact.?less|trim-id|akt-id|\baid\b|rundung|coupon|gutschein|upan/i.test(line)
}

function descriptionOf(line: string, amounts: number[]): string {
  let text = line
  for (const value of amounts) {
    text = text.replace(Math.abs(value).toFixed(2), ' ')
  }
  return text
    .replace(/^\d{4,8}\s+/, '')
    .replace(/^[A-C]\s+(?=[A-Za-zÄÖÜäöü0-9])/u, '')
    .replace(/^\d\s+(?=[A-Za-zÄÖÜäöü])/u, '')
    .replace(/\s+[A-C]$/u, '')
    .replace(/\*|#/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

function findWhen(text: string): string | null {
  const repaired = text
    .replace(/(\d{2})\s*:\s*(\d{2})(?:\s*:\s*(\d{2}))?/g, (_match, hour, minute, second) => `${hour}:${minute}:${second || '00'}`)
    .replace(/(\d{2}),0\d(\d)\s*,\s*(20\d{2})/g, '$1.0$2.$3')
    .replace(/(\d{2})[.,/](\d{2})[.,/](20\d{2})/g, '$1.$2.$3')
  const full = repaired.match(/(\d{2})\.(\d{2})\.(20\d{2})/)
  const short = full ? null : repaired.match(/(\d{2})\.(\d{2})\.(\d{2})(?!\d)/)
  const date = full || (short ? [short[0], short[1], short[2], `20${short[3]}`] : null)
  if (!date) return null
  const day = Number(date[1])
  const month = Number(date[2])
  if (day < 1 || day > 31 || month < 1 || month > 12) return null
  const after = repaired.slice(repaired.indexOf(date[0]))
  const time = after.match(/(\d{2}):(\d{2})(?::(\d{2}))?/)
  const clock = time && Number(time[1]) < 24 && Number(time[2]) < 60 ? `${time[1]}:${time[2]}:${time[3] || '00'}` : '00:00:00'
  return `${date[3]}-${date[2]}-${date[1]} ${clock}`
}

function findTotal(text: string): number | null {
  const normalized = normalizeLine(text)
  const aldi = normalized.match(/aldi\s+preis\s+(\d+\.\d{2})/i)
  if (aldi && Number(aldi[1]) > 0) return Number(aldi[1])
  const lidl = normalized.match(/(?:zu\s+zah\w*|dein\s+\S+\s+preis|lidl\s+preis)\s+(\d+\.\d{2})/i)
  if (lidl && Number(lidl[1]) > 0) return Number(lidl[1])
  const labeled = normalized.match(/(?:total\s+chf|summe\s+chf)\s+(\d+\.\d{2})/i)
  if (labeled && Number(labeled[1]) > 0) return Number(labeled[1])
  const paid = normalized.match(/(?:kreditkarten|mastercard|maestro|visa|amex|twint)\s+(\d+\.\d{2})/i)
  if (paid && Number(paid[1]) > 0) return Number(paid[1])
  return null
}

function findPayment(text: string): string | null {
  const match = text.match(/mastercard|wastercard|maestro|visa|amex|twint|kreditkarten/i)
  if (!match) return null
  const word = match[0].toLowerCase()
  if (word === 'mastercard' || word === 'wastercard') return 'Mastercard'
  if (word === 'maestro') return 'Maestro'
  if (word === 'visa') return 'Visa'
  if (word === 'amex') return 'Amex'
  if (word === 'twint') return 'TWINT'
  return 'Card'
}

function findChain(text: string): string | null {
  const loose = text.replace(/land[!|\]]/gi, 'Landi')
  if (/ochsner/i.test(loose)) return 'Ochsner Sport'
  if (/denner/i.test(loose)) return 'Denner'
  if (/landi/i.test(loose)) return 'Landi'
  if (/migros/i.test(text)) return 'Migros'
  if (/\bcoop\b/i.test(text)) return 'Coop'
  if (/aldi/i.test(text)) return 'Aldi'
  if (/lidl/i.test(text)) return 'Lidl'
  return null
}

function findStore(lines: string[], chain: string | null): string | null {
  if (chain === 'Landi') {
    const shop = lines.find((line) => /laden/i.test(line))
    if (shop) return shop.replace(/land[!|]/i, 'Landi').replace(/\s+/g, ' ').trim().slice(0, 200)
    return 'Landi'
  }
  if (chain === 'Ochsner Sport') {
    if (lines.some((line) => /rapperswil/i.test(line))) return 'Ochsner Sport Rapperswil'
    if (lines.some((line) => /sonnenhof/i.test(line))) return 'Ochsner Sport Sonnenhof'
    return 'Ochsner Sport'
  }
  if (chain === 'Aldi') {
    const place = lines.map(normalizeLine).map((line) => line.match(/(\d{4})\s+([A-Za-zÄÖÜäöü][A-Za-zÄÖÜäöü .-]{1,})/)).find(Boolean)
    const city = place?.[2].replace(/[^A-Za-zÄÖÜäöü .-]/g, '').trim()
    return city ? `Aldi ${city}` : 'Aldi'
  }
  if (chain === 'Lidl') {
    const index = lines.findIndex((line) => /einkauf\s+get[aä]tigt/i.test(line))
    const place = index >= 0 ? lines.slice(index + 1).map(normalizeLine).find((line) => /[A-Za-zÄÖÜäöü]{3,}/.test(line) && !/details|filiale/i.test(line)) : null
    const city = place?.split('(')[0].replace(/[^A-Za-zÄÖÜäöü .-]/g, '').trim()
    return city ? `Lidl ${city}` : 'Lidl'
  }
  if (chain === 'Denner') {
    const street = lines.findIndex((line) => /strasse|str\./i.test(line))
    const place = street > 0 ? lines[street - 1] : null
    if (place && place.length < 40 && !/denner|tel|www/i.test(place)) return `Denner ${place.replace(/[^A-Za-zÄÖÜäöü .-]/g, '').trim()}`.trim()
    return 'Denner'
  }
  return chain
}

function ochsnerItems(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let current: { description: string; quantity: number; listPrice: number | null; paid: number | null; coupon: number | null } | null = null
  let pendingPaid: number | null = null
  let pendingQty = 1
  let armed = false
  const close = () => {
    if (!current) return
    let lineTotal = current.paid
    if (current.listPrice != null && current.coupon != null) {
      const afterCoupon = round2(current.listPrice - current.coupon)
      if (lineTotal == null || Math.abs(lineTotal - afterCoupon) > 0.5) lineTotal = afterCoupon
    }
    if (lineTotal != null) {
      items.push({
        description: current.description,
        quantity: current.quantity,
        weight: null,
        unitPrice: current.listPrice ?? lineTotal,
        lineTotal,
      })
    }
    current = null
  }
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line) continue
    if (/^summe\b|^total\s+chf\b/i.test(line)) {
      if (current) break
      continue
    }
    if (/coupon|oupon|oupen/i.test(line)) {
      const amounts = moneyValues(line)
      if (current && amounts.length) current.coupon = Math.abs(amounts[amounts.length - 1])
      armed = false
      continue
    }
    if (/ochsner|\bsport\b|sonnenhof|rapperswil|strasse|str\.|tel\b|www\.|mwst|rückgeld|rueckgeld|amex|mastercard|datum|firma|club|twint|klarna/i.test(line)) {
      armed = false
      continue
    }
    const brand = line.match(/^([A-Za-zÄÖÜäöü]{3,20})(?:\s+(\d+\.\d{2}))?$/)
    if (brand && (brand[2] || armed)) {
      armed = false
      close()
      current = {
        description: brand[1],
        quantity: pendingQty,
        listPrice: brand[2] ? Number(brand[2]) : null,
        paid: pendingPaid,
        coupon: null,
      }
      pendingPaid = null
      pendingQty = 1
      continue
    }
    const amounts = moneyValues(line)
    if (amounts.length && /\d{5,}/.test(line)) {
      const qty = line.match(/^[|:\s]*(\d{1,2})\s+\d/)
      pendingQty = qty && Number(qty[1]) > 0 ? Number(qty[1]) : 1
      pendingPaid = amounts[amounts.length - 1]
      if (current && current.paid == null) current.paid = pendingPaid
      armed = true
      continue
    }
    if (amounts.length === 1 && current && current.listPrice == null) current.listPrice = amounts[0]
    armed = false
  }
  close()
  return items
}

function landiItems(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let pending: ParsedItem | null = null
  let started = false
  const push = () => {
    if (!pending?.description) {
      pending = null
      return
    }
    items.push(pending)
    pending = null
  }
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line) continue
    if (/artikel/i.test(line) && /betrag/i.test(line)) {
      started = true
      continue
    }
    if (!started && /^\d{5,8}\s+[A-Za-zÄÖÜäöü]/.test(line) && moneyValues(line).length) started = true
    if (!started) continue
    if (/^tot[aeo]!?\w*\s+chf\b/i.test(line) || /^erhalten\b/i.test(line) || /^mastercard\b/i.test(line) || /^buchung\b/i.test(line)) break
    const quantity = line.match(/(\d+)\s*[xX×]\s*(\d+\.\d{2})/)
    if (quantity && pending && pending.lineTotal == null) {
      const count = Number(quantity[1])
      const unit = Number(quantity[2])
      const amounts = moneyValues(line)
      const lineTotal = amounts.length > 1 ? amounts[amounts.length - 1] : null
      pending.quantity = count
      pending.unitPrice = unit
      pending.lineTotal = lineTotal
      if (count > 1 && lineTotal != null && Math.abs(count * unit - lineTotal) > 0.05) pending.unitPrice = round2(lineTotal / count)
      push()
      continue
    }
    const product = line.match(/^\d{5,8}\s+(.+)/)
    if (!product) continue
    const amounts = moneyValues(product[1])
    const description = descriptionOf(product[1], amounts).replace(/[\s|#*)\]€]+$/g, '').trim()
    if (description.length < 3 || !/[A-Za-zÄÖÜäöü]/.test(description)) continue
    push()
    const lineTotal = amounts.length ? amounts[amounts.length - 1] : null
    pending = {
      description,
      quantity: 1,
      weight: null,
      unitPrice: lineTotal,
      lineTotal,
    }
  }
  push()
  return items
}

function dennerItems(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let pending: ParsedItem | null = null
  const push = () => {
    if (!pending?.description) {
      pending = null
      return
    }
    items.push(pending)
    pending = null
  }
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line) continue
    if (/^total\s+chf\b/i.test(line)) break
    const weight = line.match(/(\d+\.\d{3})\s*k\w*\s*[xX×]\s*(\d+\.\d{2})/i)
    if (weight && pending && pending.lineTotal == null) {
      pending.weight = Number(weight[1])
      pending.unitPrice = Number(weight[2])
      continue
    }
    const quantity = line.match(/(\d+)\s*[xX×]\s*(\d+\.\d{2})/)
    if (quantity && pending && pending.lineTotal == null) {
      const count = Number(quantity[1])
      const unit = Number(quantity[2])
      const amounts = moneyValues(line)
      const lineTotal = amounts.length > 1 ? amounts[amounts.length - 1] : null
      pending.quantity = count
      pending.unitPrice = unit
      pending.lineTotal = lineTotal
      if (count > 1 && lineTotal != null && Math.abs(count * unit - lineTotal) > 0.05) pending.unitPrice = round2(lineTotal / count)
      continue
    }
    if (/^statt\b/i.test(line) && pending && pending.lineTotal == null) {
      const amounts = moneyValues(line)
      if (amounts.length) pending.lineTotal = amounts[amounts.length - 1]
      continue
    }
    if (skipLine(line)) continue
    const product = line.match(/^[;:.|]*\s*[ABC]\s+(.+)/i)
    if (!product) continue
    const amounts = moneyValues(product[1])
    const description = descriptionOf(product[1], amounts).replace(/[\s|#*)\]]+$/g, '').trim()
    if (description.length < 3 || !/[A-Za-zÄÖÜäöü]/.test(description)) continue
    push()
    const lineTotal = amounts.length ? amounts[amounts.length - 1] : null
    pending = {
      description,
      quantity: 1,
      weight: null,
      unitPrice: lineTotal,
      lineTotal,
    }
  }
  push()
  return items
}

function aldiItems(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let pending: { count: number; unit: number } | null = null
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line) continue
    if (/^zwischensumme\b|^rundung\b|^aldi\s+preis\b|^total-eft\b|^total\b|cardholder|^mastercard\b|^maestro\b/i.test(line)) break
    const quantity = line.match(/^(\d+)\s*[xX×]+\s*(\d+\.\d{2})$/)
    if (quantity) {
      pending = { count: Number(quantity[1]), unit: Number(quantity[2]) }
      continue
    }
    const product = line.replace(/^[^0-9]+/, '').match(/^\d{5,8}\s+(.+)$/)
    if (!product) continue
    const amounts = moneyValues(product[1])
    if (!amounts.length) continue
    const lineTotal = amounts[amounts.length - 1]
    const description = descriptionOf(product[1], amounts).replace(/\s+[ABD]$/i, '').replace(/[\s.|]+$/g, '').trim()
    if (description.length < 2 || !/[A-Za-zÄÖÜäöü]/.test(description)) continue
    const count = pending?.count || 1
    items.push({
      description,
      quantity: count,
      weight: null,
      unitPrice: pending?.unit ?? (count > 1 ? round2(lineTotal / count) : lineTotal),
      lineTotal,
    })
    pending = null
  }
  return items
}

function lidlItems(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let started = false
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line) continue
    if (/^chf$/i.test(line)) {
      started = true
      continue
    }
    if (!started && /\d+\.\d{2}\s*[ABD]\s*$/i.test(line)) started = true
    if (!started) continue
    if (/^zu\s+zah|^karte\b|^kundenbeleg\b|^gesamter\s+preis|^buchung\b|^\*\*\*/i.test(line)) break
    if (/preis/i.test(line) && !/[ABD]\s*$/i.test(line)) break
    const quantity = line.match(/^[^\d]*(\d+)\s*[xX×]+\s*(\d+\.\d{2})\s*$/)
    const previous = items[items.length - 1]
    if (quantity && previous?.lineTotal != null) {
      const count = Number(quantity[1])
      const unit = Number(quantity[2])
      if (Math.abs(Math.abs(previous.lineTotal) - round2(count * unit)) < 0.08) {
        previous.quantity = count
        previous.unitPrice = unit
      }
      continue
    }
    if (/mwst|total-eft|hotline|www\.|lidl\.ch|punkte|filiale|kundenbeleg/i.test(line)) continue
    const amounts = moneyValues(line)
    if (!amounts.length) continue
    let price = amounts[amounts.length - 1]
    const discount = /plus|plns|flus|reba|rsba|rebu|rebh/i.test(line)
    if (discount) price = -Math.abs(price)
    const description = (discount ? 'Lidl Plus Rabatt' : descriptionOf(line, [price]).replace(/\s+[ABD]$/i, '').trim())
    if (description.length < 2 || !/[A-Za-zÄÖÜäöü]/.test(description)) continue
    if (!discount && /^[^A-Za-zÄÖÜäöü]*$/.test(description.replace(/[xX×%&.\s]/g, ''))) continue
    items.push({ description, quantity: price < 0 ? null : 1, weight: null, unitPrice: price, lineTotal: price })
  }
  return items
}

function itemsFrom(lines: string[]): ParsedItem[] {
  const items: ParsedItem[] = []
  let pending: ParsedItem | null = null
  const push = () => {
    if (!pending) return
    if (pending.description) items.push(pending)
    pending = null
  }
  for (const raw of lines) {
    const line = normalizeLine(raw)
    if (!line || skipLine(line)) continue
    const weight = line.match(/(\d+\.\d{3})\s*k\w*\s*[xX×]\s*(\d+\.\d{2})/i)
    if (weight && pending && pending.lineTotal == null) {
      pending.weight = Number(weight[1])
      pending.unitPrice = Number(weight[2])
      continue
    }
    const quantity = line.match(/(\d+)\s*[xX×]\s*(\d+\.\d{2})/)
    if (quantity && pending && pending.lineTotal == null) {
      const count = Number(quantity[1])
      const unit = Number(quantity[2])
      const amounts = moneyValues(line)
      const lineTotal = amounts.length > 1 ? amounts[amounts.length - 1] : null
      pending.quantity = count
      pending.unitPrice = unit
      pending.lineTotal = lineTotal
      if (count > 1 && lineTotal != null && Math.abs(count * unit - lineTotal) > 0.05) pending.unitPrice = round2(lineTotal / count)
      continue
    }
    if (/^statt\b/i.test(line) && pending?.weight != null && pending.lineTotal == null) {
      const amounts = moneyValues(line)
      if (amounts.length) pending.lineTotal = amounts[amounts.length - 1]
      continue
    }
    const amounts = moneyValues(line)
    const description = descriptionOf(line, amounts)
    if (description.length < 3 || !/[A-Za-zÄÖÜäöü]/.test(description)) continue
    push()
    const lineTotal = amounts.length ? amounts[amounts.length - 1] : null
    pending = {
      description,
      quantity: 1,
      weight: null,
      unitPrice: lineTotal,
      lineTotal,
    }
  }
  push()
  return items
}

export function parsePhotoReceipt(text: string, notes: string | null = photoNote): ParsedReceipts {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const chain = findChain(text)
  const cards = [...text.matchAll(/([XKx*]{2,})[\s./-]*(\d{4})/g)]
  const card = cards.sort((left, right) => right[1].length - left[1].length)[0]?.[2] || null
  const receipt: ParsedReceipt = {
    storeName: findStore(lines, chain),
    storeChain: chain,
    purchasedAt: findWhen(text),
    totalAmount: findTotal(text),
    currency: 'CHF',
    paymentMethod: findPayment(text),
    cardHint: card,
    notes,
    rawText: text.slice(0, 20000),
    items: chain === 'Denner' ? dennerItems(lines) : chain === 'Landi' ? landiItems(lines) : chain === 'Ochsner Sport' ? ochsnerItems(lines) : chain === 'Aldi' ? aldiItems(lines) : chain === 'Lidl' ? lidlItems(lines) : itemsFrom(lines),
  }
  return { kind: 'receipts', receipts: [receipt] }
}
