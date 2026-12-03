'use client'

import { useMemo, useState } from 'react'

type Row = { date: string; sales: number; profit: number; quantity: number }
type Forecast = { date: string; value: number }
type CsvData = { headers: string[]; records: string[][]; fileName: string }
type ColumnMapping = { date: number; sales: number; profit: number; quantity: number; orderId: number }

const OPTIONAL_COLUMN = -1

function movingAverageForecast(rows: Row[], horizon: number, window = 7): Forecast[] {
  const work = rows.map(row => row.sales)
  const result: Forecast[] = []
  const lastDate = new Date(`${rows[rows.length - 1].date}T00:00:00Z`)

  for (let i = 1; i <= horizon; i++) {
    const slice = work.slice(Math.max(0, work.length - window))
    const average = slice.reduce((sum, value) => sum + value, 0) / slice.length
    const recent = work.slice(Math.max(0, work.length - Math.min(14, work.length)))
    const x = recent.map((_, index) => index)
    const yBar = recent.reduce((sum, value) => sum + value, 0) / recent.length
    const xBar = x.reduce((sum, value) => sum + value, 0) / x.length
    const denominator = x.reduce((sum, value) => sum + (value - xBar) ** 2, 0) || 1
    const slope = x.reduce((sum, value, index) => sum + (value - xBar) * (recent[index] - yBar), 0) / denominator
    const next = Math.max(0, average * 0.75 + (yBar + slope * x.length) * 0.25)
    work.push(next)

    const date = new Date(lastDate)
    date.setUTCDate(date.getUTCDate() + i)
    result.push({ date: date.toISOString().slice(0, 10), value: Math.round(next) })
  }

  return result
}

function parseCSV(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let index = 0; index < text.length; index++) {
    const character = text[index]

    if (character === '"') {
      if (inQuotes && text[index + 1] === '"') {
        cell += '"'
        index++
      } else {
        inQuotes = !inQuotes
      }
    } else if (character === ',' && !inQuotes) {
      row.push(cell)
      cell = ''
    } else if ((character === '\n' || character === '\r') && !inQuotes) {
      if (character === '\r' && text[index + 1] === '\n') index++
      row.push(cell)
      if (row.some(value => value.trim() !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }

  if (inQuotes) throw new Error('The CSV contains a quoted field that was not closed.')
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    if (row.some(value => value.trim() !== '')) rows.push(row)
  }
  if (rows.length < 2) throw new Error('CSV needs a header row and at least one data row.')

  const headers = rows[0].map(value => value.replace(/^\uFEFF/, '').trim())
  if (headers.some(header => !header)) throw new Error('Every CSV column needs a header.')

  const records = rows.slice(1)
  const malformedRow = records.findIndex(record => record.length !== headers.length)
  if (malformedRow >= 0) {
    throw new Error(`CSV row ${malformedRow + 2} has ${records[malformedRow].length} columns; expected ${headers.length}.`)
  }

  return [headers, ...records]
}

function normalizeHeader(value: string) {
  return value.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function findColumn(headers: string[], candidates: string[]) {
  const normalizedCandidates = candidates.map(normalizeHeader)
  return headers.findIndex(header => normalizedCandidates.includes(normalizeHeader(header)))
}

function parseDate(value: string): string | null {
  const input = value.trim()
  const isoDate = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  const usDate = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  let year: number
  let month: number
  let day: number

  if (isoDate) {
    year = Number(isoDate[1])
    month = Number(isoDate[2])
    day = Number(isoDate[3])
  } else if (usDate) {
    month = Number(usDate[1])
    day = Number(usDate[2])
    year = Number(usDate[3])
  } else {
    const timestamp = Date.parse(input)
    return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString().slice(0, 10)
  }

  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return date.toISOString().slice(0, 10)
}

function parseNumber(value: string): number | null {
  const input = value.trim()
  if (!input) return null
  const isNegative = input.startsWith('(') && input.endsWith(')')
  const cleaned = input.replace(/[$,]/g, '').replace(/[()]/g, '').trim()
  const number = Number(cleaned)
  if (!Number.isFinite(number)) return null
  return isNegative ? -Math.abs(number) : number
}

function aggregateByDate(csv: CsvData, mapping: ColumnMapping): { rows: Row[]; totalOrders: number } {
  if (mapping.date === OPTIONAL_COLUMN || mapping.sales === OPTIONAL_COLUMN) {
    throw new Error('Select both a date column and a sales column to build the dashboard.')
  }

  const daily = new Map<string, { sales: number; profit: number; quantity: number }>()
  const orderIds = new Set<string>()

  csv.records.forEach((record, index) => {
    const line = index + 2
    const date = parseDate(record[mapping.date])
    const sales = parseNumber(record[mapping.sales])
    if (!date) throw new Error(`Could not read a valid date on CSV row ${line}.`)
    if (sales === null) throw new Error(`Could not read a valid sales value on CSV row ${line}.`)

    const profitValue = mapping.profit === OPTIONAL_COLUMN ? '' : record[mapping.profit].trim()
    const quantityValue = mapping.quantity === OPTIONAL_COLUMN ? '' : record[mapping.quantity].trim()
    const profit = profitValue ? parseNumber(profitValue) : 0
    const quantity = quantityValue ? parseNumber(quantityValue) : 0
    if (profit === null) throw new Error(`Could not read a valid profit value on CSV row ${line}.`)
    if (quantity === null) throw new Error(`Could not read a valid quantity value on CSV row ${line}.`)

    const orderId = mapping.orderId === OPTIONAL_COLUMN ? '' : record[mapping.orderId].trim()
    const current = daily.get(date) ?? { sales: 0, profit: 0, quantity: 0 }
    current.sales += sales
    current.profit += profit
    current.quantity += quantity
    if (orderId) {
      orderIds.add(orderId)
    }
    daily.set(date, current)
  })

  if (!daily.size) throw new Error('No valid sales records were found in the CSV.')

  const dates = [...daily.keys()].sort()
  const firstDay = new Date(`${dates[0]}T00:00:00Z`)
  const lastDay = new Date(`${dates[dates.length - 1]}T00:00:00Z`)
  const dayCount = Math.round((lastDay.getTime() - firstDay.getTime()) / 86400000) + 1
  if (dayCount > 20000) throw new Error('The selected date range is over 20,000 days. Choose a smaller date range.')

  const rows: Row[] = []
  for (let offset = 0; offset < dayCount; offset++) {
    const date = new Date(firstDay)
    date.setUTCDate(date.getUTCDate() + offset)
    const key = date.toISOString().slice(0, 10)
    const values = daily.get(key)
    rows.push({
      date: key,
      sales: values?.sales ?? 0,
      profit: values?.profit ?? 0,
      quantity: values?.quantity ?? 0,
    })
  }

  return { rows, totalOrders: orderIds.size }
}

function fmt(n: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n)
}

function fmtNumber(n: number) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n)
}

function columnSelect(
  label: string,
  value: number,
  headers: string[],
  onChange: (value: number) => void,
  required = false,
) {
  return <label className="columnField">
    <span>{label}{required ? ' *' : ''}</span>
    <select value={value} onChange={event => onChange(Number(event.target.value))}>
      {!required && <option value={OPTIONAL_COLUMN}>Not included</option>}
      {required && <option value={OPTIONAL_COLUMN}>Select column</option>}
      {headers.map((header, index) => <option key={`${header}-${index}`} value={index}>{header}</option>)}
    </select>
  </label>
}

export default function Home() {
  const [csv, setCsv] = useState<CsvData | null>(null)
  const [mapping, setMapping] = useState<ColumnMapping>({
    date: OPTIONAL_COLUMN,
    sales: OPTIONAL_COLUMN,
    profit: OPTIONAL_COLUMN,
    quantity: OPTIONAL_COLUMN,
    orderId: OPTIONAL_COLUMN,
  })
  const [horizon, setHorizon] = useState(30)
  const [error, setError] = useState('')

  const result = useMemo(() => {
    if (!csv) return { rows: [] as Row[], totalOrders: 0, error: '' }
    try {
      return { ...aggregateByDate(csv, mapping), error: '' }
    } catch (cause) {
      return { rows: [] as Row[], totalOrders: 0, error: cause instanceof Error ? cause.message : 'Could not process this CSV.' }
    }
  }, [csv, mapping])
  const rows = result.rows
  const forecast = useMemo(() => rows.length ? movingAverageForecast(rows, horizon) : [], [rows, horizon])
  const total = rows.reduce((sum, row) => sum + row.sales, 0)
  const avg = rows.length ? total / rows.length : 0
  const forecastTotal = forecast.reduce((sum, row) => sum + row.value, 0)
  const growth = avg && forecast.length ? ((forecast[forecast.length - 1].value / avg) - 1) * 100 : 0
  const hasProfit = mapping.profit !== OPTIONAL_COLUMN
  const hasQuantity = mapping.quantity !== OPTIONAL_COLUMN
  const hasOrders = mapping.orderId !== OPTIONAL_COLUMN
  const totalProfit = rows.reduce((sum, row) => sum + row.profit, 0)
  const quantitySold = rows.reduce((sum, row) => sum + row.quantity, 0)
  const totalOrders = result.totalOrders
  const chartRows = [
    ...rows.slice(-30).map(row => ({ date: row.date, value: row.sales, actual: true })),
    ...forecast.map(row => ({ date: row.date, value: row.value, actual: false })),
  ]
  const max = Math.max(...chartRows.map(point => point.value), 1)

  async function upload(file: File) {
    setError('')
    setCsv(null)
    try {
      const parsed = parseCSV(await file.text())
      const headers = parsed[0]
      const records = parsed.slice(1)
      setCsv({ headers, records, fileName: file.name })
      setMapping({
        date: findColumn(headers, ['date', 'order date', 'transaction date', 'ds']),
        sales: findColumn(headers, ['sales', 'revenue', 'amount', 'total sales']),
        profit: findColumn(headers, ['profit', 'net profit', 'total profit']),
        quantity: findColumn(headers, ['quantity', 'quantity sold', 'qty', 'units']),
        orderId: findColumn(headers, ['order id', 'order number', 'order no']),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read this CSV.')
    }
  }

  function updateMapping(field: keyof ColumnMapping, value: number) {
    setMapping(current => ({ ...current, [field]: value }))
  }

  return <main>
    <nav className="nav"><div className="brand"><span className="logo">S</span> SalesCast</div></nav>

    <section className="hero">
      <div>
        <div className="eyebrow">SALES INTELLIGENCE</div>
        <h1>Turn your sales data<br /><em>into a forecast.</em></h1>
        <p>Upload your historical sales CSV to explore performance and generate a forward-looking forecast.</p>
      </div>
      <label className="upload">
        <input type="file" accept=".csv,text/csv" onChange={event => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
          event.target.value = ''
        }} />
        <span>＋ Upload CSV</span>
        <small>Your CSV · Date + Sales columns</small>
      </label>
    </section>

    {error && <div className="error">{error}</div>}

    {!csv ? <section className="empty card">
      <div className="emptyIcon">↑</div>
      <h2>Upload your sales data to get started</h2>
      <p>Choose an order-level or daily-summary CSV. You can map the columns after uploading.</p>
      <div className="format">Required columns: a date and sales/revenue amount<br />Optional columns: profit, order ID, and quantity<br />Quoted text and commas inside CSV values are supported</div>
    </section> : <>
      <section className="card mapping">
        <div className="cardHead">
          <div><span className="label">DATA SETUP</span><h2>Match your CSV columns</h2></div>
          <div className="source">{csv.fileName} · {csv.records.length.toLocaleString()} rows</div>
        </div>
        <p className="mappingHelp">Choose the columns to use. Rows with the same date are combined into one daily total.</p>
        <div className="columnGrid">
          {columnSelect('Date', mapping.date, csv.headers, value => updateMapping('date', value), true)}
          {columnSelect('Sales', mapping.sales, csv.headers, value => updateMapping('sales', value), true)}
          {columnSelect('Profit', mapping.profit, csv.headers, value => updateMapping('profit', value))}
          {columnSelect('Quantity', mapping.quantity, csv.headers, value => updateMapping('quantity', value))}
          {columnSelect('Order ID', mapping.orderId, csv.headers, value => updateMapping('orderId', value))}
        </div>
        <small className="mappingNote">Dates without records are treated as $0 sales. Order counts use unique Order IDs.</small>
      </section>

      {result.error && <div className="error mappingError">{result.error}</div>}

      {rows.length > 0 && <>
        <section className="controls">
          <div><span>Forecast horizon</span><div className="seg">{[7, 30, 60, 90].map(days => <button key={days} className={horizon === days ? 'active' : ''} onClick={() => setHorizon(days)}>{days} days</button>)}</div></div>
          <div className="source">Daily totals · {rows.length.toLocaleString()} calendar days</div>
        </section>

        <section className="grid">
          <div className="card metric"><span>Total Sales</span><strong>{fmt(total)}</strong><small>Sum of selected sales column</small></div>
          <div className="card metric"><span>Total Profit</span><strong>{hasProfit ? fmt(totalProfit) : '—'}</strong><small>{hasProfit ? 'Sum of selected profit column' : 'Select a profit column'}</small></div>
          <div className="card metric"><span>Total Orders</span><strong>{hasOrders ? fmtNumber(totalOrders) : '—'}</strong><small>{hasOrders ? 'Unique order IDs' : 'Select an order ID column'}</small></div>
          <div className="card metric"><span>Quantity Sold</span><strong>{hasQuantity ? fmtNumber(quantitySold) : '—'}</strong><small>{hasQuantity ? 'Sum of selected quantity column' : 'Select a quantity column'}</small></div>
          <div className="card metric"><span>Average Daily Sales</span><strong>{fmt(avg)}</strong><small>Includes dates with no records</small></div>
          <div className="card metric"><span>Forecast Revenue</span><strong>{fmt(forecastTotal)}</strong><small>Next {horizon} calendar days</small></div>
          <div className="card metric"><span>End-Period Change</span><strong className={growth >= 0 ? 'positive' : 'negative'}>{growth >= 0 ? '+' : ''}{growth.toFixed(1)}%</strong><small>Final forecast day vs. daily average</small></div>
        </section>

        <section className="card chartCard">
          <div className="cardHead"><div><span className="label">FORECAST</span><h2>Daily sales & projected revenue</h2></div><div className="legend"><span className="dot actual" />Actual <span className="dot forecast" />Forecast</div></div>
          <div className="chart"><div className="ylabels"><span>{fmt(max)}</span><span>{fmt(max * .5)}</span><span>$0</span></div><div className="bars">{chartRows.map((point, index) => <div className="barWrap" key={`${point.date}-${index}`}><div className={'bar ' + (point.actual ? 'actualBar' : 'forecastBar')} style={{ height: `${Math.max(2, point.value / max * 100)}%` }} title={`${point.date}: ${fmt(point.value)}`} /></div>)}</div></div>
          <div className="xlabels"><span>{chartRows[0]?.date}</span><span>{chartRows[Math.floor(chartRows.length / 2)]?.date}</span><span>{chartRows[chartRows.length - 1]?.date}</span></div>
        </section>

        <section className="lower">
          <div className="card tableCard"><div className="cardHead"><div><span className="label">NEXT PERIOD</span><h2>Forecast detail</h2></div></div><div className="table"><div className="tr th"><span>Date</span><span>Projected sales</span></div>{forecast.slice(0, 8).map(row => <div className="tr" key={row.date}><span>{row.date}</span><strong>{fmt(row.value)}</strong></div>)}</div></div>
          <div className="card about"><span className="label">MODEL NOTES</span><h2>How the forecast works</h2><p>Order records are grouped into daily sales totals before forecasting. Missing calendar dates are treated as zero sales. The forecast blends a 7-day moving average with a short-term trend.</p><div className="steps"><span>01</span><div><b>Aggregate</b><small>Sum sales by calendar date</small></div><span>02</span><div><b>Estimate</b><small>7-day average + recent trend</small></div><span>03</span><div><b>Project</b><small>Forecast the selected horizon</small></div></div></div>
        </section>
      </>}
    </>}
  </main>
}
