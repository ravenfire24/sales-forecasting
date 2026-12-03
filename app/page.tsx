'use client'

import { useEffect, useMemo, useState } from 'react'

type Row = { date: string; sales: number; profit: number; quantity: number }
type Forecast = { date: string; value: number }
type CsvData = { headers: string[]; records: string[][]; fileName: string }
type ColumnMapping = { date: number; sales: number; profit: number; quantity: number; orderId: number }
type ForecastModel = 'weekday-seasonal' | 'rolling-average'
type ForecastSnapshot = {
  id: string
  savedAt: string
  fileName: string
  dateColumn: string
  salesColumn: string
  horizon: number
  model: ForecastModel
  forecast: Forecast[]
}
type ModelEvaluation = {
  model: ForecastModel
  validationDays: number
  selectionWindows: number
  weekdayWape: number | null
  rollingWape: number | null
}

const OPTIONAL_COLUMN = -1
const SNAPSHOT_STORAGE_KEY = 'salescast:forecast-snapshots:v1'

function isForecast(value: unknown): value is Forecast {
  if (typeof value !== 'object' || value === null) return false
  const point = value as Record<string, unknown>
  return typeof point.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(point.date) &&
    typeof point.value === 'number' &&
    Number.isFinite(point.value)
}

function isForecastSnapshot(value: unknown): value is ForecastSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as Record<string, unknown>
  return typeof snapshot.id === 'string' &&
    typeof snapshot.savedAt === 'string' &&
    typeof snapshot.fileName === 'string' &&
    typeof snapshot.dateColumn === 'string' &&
    typeof snapshot.salesColumn === 'string' &&
    typeof snapshot.horizon === 'number' &&
    Number.isInteger(snapshot.horizon) &&
    snapshot.horizon > 0 &&
    (snapshot.model === 'weekday-seasonal' || snapshot.model === 'rolling-average') &&
    Array.isArray(snapshot.forecast) &&
    snapshot.forecast.every(isForecast)
}

function compareSnapshot(
  snapshot: ForecastSnapshot,
  fileName: string,
  dateColumn: string,
  salesColumn: string,
  rows: Row[],
) {
  if (
    snapshot.fileName.toLowerCase() !== fileName.toLowerCase() ||
    snapshot.dateColumn !== dateColumn ||
    snapshot.salesColumn !== salesColumn
  ) {
    return { status: 'different-data' as const }
  }

  const actualByDate = new Map(rows.map(row => [row.date, row.sales]))
  const matches = snapshot.forecast.flatMap(point => {
    const actual = actualByDate.get(point.date)
    return actual === undefined ? [] : [{ predicted: point.value, actual }]
  })
  if (!matches.length) return { status: 'waiting' as const }

  const actualTotal = matches.reduce((sum, point) => sum + Math.abs(point.actual), 0)
  const absoluteError = matches.reduce((sum, point) => sum + Math.abs(point.predicted - point.actual), 0)
  return {
    status: 'matched' as const,
    matchedDays: matches.length,
    forecastDays: snapshot.forecast.length,
    absoluteError,
    wape: actualTotal ? absoluteError / actualTotal * 100 : null,
  }
}

function addDays(date: string, days: number) {
  const result = new Date(`${date}T00:00:00Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

function predictWeekday(history: Row[], date: string) {
  const cutoff = new Date(`${date}T00:00:00Z`).getTime() - 56 * 86400000
  const matches = history.filter(row =>
    new Date(`${row.date}T00:00:00Z`).getTime() >= cutoff &&
    weekday(row.date) === weekday(date),
  )
  if (matches.length) return matches.reduce((sum, row) => sum + row.sales, 0) / matches.length
  return predictRollingAverage(history)
}

function predictRollingAverage(history: Row[]) {
  const recent = history.slice(-7)
  return recent.reduce((sum, row) => sum + row.sales, 0) / recent.length
}

function modelLabel(model: ForecastModel) {
  return model === 'weekday-seasonal' ? 'Same weekday pattern' : 'Average of last 7 recorded days'
}

function evaluateModels(rows: Row[], horizon: number): ModelEvaluation {
  const periods: { actualTotal: number; weekdayError: number; rollingError: number; days: number }[] = []
  const lastDate = rows[rows.length - 1]?.date

  if (!lastDate) {
    return { model: 'weekday-seasonal', validationDays: 0, selectionWindows: 0, weekdayWape: null, rollingWape: null }
  }

  for (let window = 0; window < 3; window++) {
    const windowEnd = addDays(lastDate, -window * horizon)
    const cutoff = addDays(windowEnd, -horizon)
    const history = rows.filter(row => row.date <= cutoff)
    const actualRows = rows.filter(row => row.date > cutoff && row.date <= windowEnd)
    if (history.length < 28 || actualRows.length < Math.min(7, horizon)) {
      return { model: 'weekday-seasonal', validationDays: 0, selectionWindows: 0, weekdayWape: null, rollingWape: null }
    }

    const weekdayForecast = new Map(forecastSales(history, horizon, 'weekday-seasonal', cutoff).map(point => [point.date, point.value]))
    const rollingForecast = new Map(forecastSales(history, horizon, 'rolling-average', cutoff).map(point => [point.date, point.value]))
    let actualTotal = 0
    let weekdayError = 0
    let rollingError = 0
    for (const actual of actualRows) {
      actualTotal += Math.abs(actual.sales)
      weekdayError += Math.abs(actual.sales - (weekdayForecast.get(actual.date) ?? 0))
      rollingError += Math.abs(actual.sales - (rollingForecast.get(actual.date) ?? 0))
    }
    periods.push({ actualTotal, weekdayError, rollingError, days: actualRows.length })
  }

  const selectionPeriods = periods.slice(1)
  const selectionActual = selectionPeriods.reduce((sum, period) => sum + period.actualTotal, 0)
  if (!selectionActual || periods[0].actualTotal === 0) {
    return { model: 'weekday-seasonal', validationDays: 0, selectionWindows: 0, weekdayWape: null, rollingWape: null }
  }

  const selectionWeekdayError = selectionPeriods.reduce((sum, period) => sum + period.weekdayError, 0)
  const selectionRollingError = selectionPeriods.reduce((sum, period) => sum + period.rollingError, 0)
  const model = selectionWeekdayError <= selectionRollingError
    ? 'weekday-seasonal'
    : 'rolling-average'
  const finalTest = periods[0]
  const weekdayWape = finalTest.weekdayError / finalTest.actualTotal * 100
  const rollingWape = finalTest.rollingError / finalTest.actualTotal * 100

  return { model, validationDays: finalTest.days, selectionWindows: selectionPeriods.length, weekdayWape, rollingWape }
}

function forecastSales(rows: Row[], horizon: number, model: ForecastModel, startDate = rows[rows.length - 1].date): Forecast[] {
  const history = [...rows]
  const result: Forecast[] = []

  for (let i = 1; i <= horizon; i++) {
    const date = addDays(startDate, i)
    const prediction = model === 'weekday-seasonal'
      ? predictWeekday(history, date)
      : predictRollingAverage(history)
    const value = Math.max(0, Math.round(prediction))
    result.push({ date, value })
    history.push({ date, sales: value, profit: 0, quantity: 0 })
  }

  return result
}

function todayLocal() {
  const today = new Date()
  const month = String(today.getMonth() + 1).padStart(2, '0')
  const day = String(today.getDate()).padStart(2, '0')
  return `${today.getFullYear()}-${month}-${day}`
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

function aggregateByDate(csv: CsvData, mapping: ColumnMapping, today: string): {
  rows: Row[]
  totalOrders: number
  futureRowsExcluded: number
} {
  if (mapping.date === OPTIONAL_COLUMN || mapping.sales === OPTIONAL_COLUMN) {
    throw new Error('Select both a date column and a sales column to build the dashboard.')
  }

  const daily = new Map<string, { sales: number; profit: number; quantity: number }>()
  const orderIds = new Set<string>()
  let futureRowsExcluded = 0

  csv.records.forEach((record, index) => {
    const line = index + 2
    const date = parseDate(record[mapping.date])
    if (!date) throw new Error(`Could not read a valid date on CSV row ${line}.`)
    if (date > today) {
      futureRowsExcluded++
      return
    }

    const sales = parseNumber(record[mapping.sales])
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

  const rows = [...daily.entries()]
    .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
    .map(([date, values]) => ({ date, ...values }))
  if (!rows.length) {
    throw new Error(futureRowsExcluded
      ? 'All sales records are dated in the future. Check the date column or upload a corrected file.'
      : 'No valid sales records were found in the CSV.')
  }

  return { rows, totalOrders: orderIds.size, futureRowsExcluded }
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
  const [snapshots, setSnapshots] = useState<ForecastSnapshot[]>([])
  const [snapshotError, setSnapshotError] = useState('')
  const [snapshotMessage, setSnapshotMessage] = useState('')
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false)
  const [snapshotStorageReady, setSnapshotStorageReady] = useState(true)
  const today = todayLocal()

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SNAPSHOT_STORAGE_KEY)
      if (saved) {
        const parsed: unknown = JSON.parse(saved)
        if (!Array.isArray(parsed) || !parsed.every(isForecastSnapshot)) {
          throw new Error('Saved forecast history is invalid. Clear it to start a new history.')
        }
        setSnapshots(parsed)
      }
    } catch (cause) {
      setSnapshotError(cause instanceof Error ? cause.message : 'Could not load saved forecast history.')
      setSnapshotStorageReady(false)
    } finally {
      setSnapshotsLoaded(true)
    }
  }, [])

  const result = useMemo(() => {
    if (!csv) return { rows: [] as Row[], totalOrders: 0, futureRowsExcluded: 0, error: '' }
    try {
      return { ...aggregateByDate(csv, mapping, today), error: '' }
    } catch (cause) {
      return {
        rows: [] as Row[],
        totalOrders: 0,
        futureRowsExcluded: 0,
        error: cause instanceof Error ? cause.message : 'Could not process this CSV.',
      }
    }
  }, [csv, mapping, today])
  const rows = result.rows
  const evaluation = useMemo(() => evaluateModels(rows, horizon), [rows, horizon])
  const selectedWape = evaluation.model === 'weekday-seasonal' ? evaluation.weekdayWape : evaluation.rollingWape
  const forecastStart = rows.length ? (rows[rows.length - 1].date > today ? rows[rows.length - 1].date : today) : today
  const forecast = useMemo(
    () => rows.length ? forecastSales(rows, horizon, evaluation.model, forecastStart) : [],
    [rows, horizon, evaluation.model, forecastStart],
  )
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

  function saveForecast() {
    if (!csv || !forecast.length || !snapshotStorageReady) return
    try {
      const snapshot: ForecastSnapshot = {
        id: crypto.randomUUID(),
        savedAt: new Date().toISOString(),
        fileName: csv.fileName,
        dateColumn: csv.headers[mapping.date],
        salesColumn: csv.headers[mapping.sales],
        horizon,
        model: evaluation.model,
        forecast,
      }
      const next = [snapshot, ...snapshots]
      window.localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(next))
      setSnapshots(next)
      setSnapshotError('')
      setSnapshotMessage('Forecast saved in this browser only.')
    } catch (cause) {
      setSnapshotError(cause instanceof Error ? cause.message : 'Could not save this forecast in the browser.')
    }
  }

  function clearSavedForecasts() {
    if (!window.confirm('Delete all saved forecast snapshots from this browser?')) return
    try {
      window.localStorage.removeItem(SNAPSHOT_STORAGE_KEY)
      setSnapshots([])
      setSnapshotError('')
      setSnapshotMessage('Saved forecasts cleared from this browser.')
      setSnapshotStorageReady(true)
    } catch (cause) {
      setSnapshotError(cause instanceof Error ? cause.message : 'Could not clear saved forecast history.')
    }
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
    {snapshotError && <div className="error">{snapshotError}</div>}

    {!csv ? <section className="empty card">
      <div className="emptyIcon">↑</div>
      <h2>Upload your sales data to get started</h2>
      <p>Choose an order-level or daily-summary CSV. You can map the columns after uploading.</p>
      <div className="format">Required columns: a date and sales/revenue amount<br />Optional columns: profit, order ID, and quantity<br />Quoted text and commas inside CSV values are supported</div>
      <div className="infoNotice">The linked Kaggle Superstore file is educational sample data, not verified business sales. Use it to demonstrate the dashboard; use completed, real sales records to assess your business.</div>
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
        <small className="mappingNote">Dates without records are left out, not assumed to be zero. Future-dated rows are excluded. Order counts use unique Order IDs. The linked Kaggle Superstore file is educational sample data, not verified business sales.</small>
      </section>

      {result.futureRowsExcluded > 0 && <div className="notice">
        Excluded {result.futureRowsExcluded.toLocaleString()} future-dated {result.futureRowsExcluded === 1 ? 'row' : 'rows'} from analysis. Check the date range if those records should be included.
      </div>}
      {result.error && <div className="error mappingError">{result.error}</div>}

      {rows.length > 0 && <>
        <section className="controls">
          <div><span>Forecast horizon</span><div className="seg">{[7, 30, 60, 90].map(days => <button key={days} className={horizon === days ? 'active' : ''} onClick={() => setHorizon(days)}>{days} days</button>)}</div></div>
          <div className="forecastActions">
            <button type="button" className="secondaryButton" onClick={saveForecast} disabled={!snapshotsLoaded || !snapshotStorageReady}>Save forecast</button>
            <div className="source">Daily totals · {rows.length.toLocaleString()} observed sales days · latest {rows[rows.length - 1].date}</div>
          </div>
        </section>
        {snapshotMessage && <div className="successMessage">{snapshotMessage}</div>}

        <section className="grid">
          <div className="card metric"><span>Total Sales</span><strong>{fmt(total)}</strong><small>Sum of selected sales column</small></div>
          <div className="card metric"><span>Total Profit</span><strong>{hasProfit ? fmt(totalProfit) : '—'}</strong><small>{hasProfit ? 'Sum of selected profit column' : 'Select a profit column'}</small></div>
          <div className="card metric"><span>Total Orders</span><strong>{hasOrders ? fmtNumber(totalOrders) : '—'}</strong><small>{hasOrders ? 'Unique order IDs' : 'Select an order ID column'}</small></div>
          <div className="card metric"><span>Quantity Sold</span><strong>{hasQuantity ? fmtNumber(quantitySold) : '—'}</strong><small>{hasQuantity ? 'Sum of selected quantity column' : 'Select a quantity column'}</small></div>
          <div className="card metric"><span>Avg. Sales per Observed Day</span><strong>{fmt(avg)}</strong><small>Does not count dates with no records</small></div>
          <div className="card metric"><span>Forecast Revenue (Estimate)</span><strong>{fmt(forecastTotal)}</strong><small>Estimated total for the next {horizon} days</small></div>
          <div className="card metric"><span>Change by Final Forecast Day</span><strong className={growth >= 0 ? 'positive' : 'negative'}>{growth >= 0 ? '+' : ''}{growth.toFixed(1)}%</strong><small>Compared with average sales on recorded days</small></div>
        </section>

        <section className="card chartCard">
          <div className="cardHead"><div><span className="label">FORECAST</span><h2>Daily sales & projected revenue</h2></div><div className="legend"><span className="dot actual" />Actual <span className="dot forecast" />Forecast</div></div>
          <div className="chart"><div className="ylabels"><span>{fmt(max)}</span><span>{fmt(max * .5)}</span><span>$0</span></div><div className="bars">{chartRows.map((point, index) => <div className="barWrap" key={`${point.date}-${index}`}><div className={'bar ' + (point.actual ? 'actualBar' : 'forecastBar')} style={{ height: `${Math.max(2, point.value / max * 100)}%` }} title={`${point.date}: ${fmt(point.value)}`} /></div>)}</div></div>
          <div className="xlabels"><span>{chartRows[0]?.date}</span><span>{chartRows[Math.floor(chartRows.length / 2)]?.date}</span><span>{chartRows[chartRows.length - 1]?.date}</span></div>
        </section>

        <section className="lower">
          <div className="card tableCard"><div className="cardHead"><div><span className="label">NEXT PERIOD</span><h2>Forecast detail</h2></div></div><div className="table"><div className="tr th"><span>Date</span><span>Projected sales</span></div>{forecast.slice(0, 8).map(row => <div className="tr" key={row.date}><span>{row.date}</span><strong>{fmt(row.value)}</strong></div>)}</div></div>
          <div className="card validationCard">
            <span className="label">HOW RELIABLE IS THIS?</span>
            <h2>Past forecast test</h2>
            {evaluation.validationDays ? <>
              <p>We chose the method using {evaluation.selectionWindows} older periods, then tested it on a separate {horizon}-day period with {evaluation.validationDays} recorded sales days.</p>
              <div className="validationStats">
                <div><small>Method used</small><strong>{modelLabel(evaluation.model)}</strong></div>
                <div><small>Error on the separate test</small><strong>{selectedWape === null ? '—' : `${selectedWape.toFixed(1)}%`}</strong></div>
                <div><small>Same weekday pattern</small><strong>{evaluation.weekdayWape === null ? '—' : `${evaluation.weekdayWape.toFixed(1)}%`}</strong></div>
                <div><small>Average of last 7 recorded days</small><strong>{evaluation.rollingWape === null ? '—' : `${evaluation.rollingWape.toFixed(1)}%`}</strong></div>
              </div>
              {selectedWape !== null && selectedWape >= 50 && <div className="validationWarning">
                This method missed actual sales by a lot in the past test. Use this forecast as a rough guide, not a basis for important decisions.
              </div>}
              <small className="validationNote">Error compares the total prediction miss with total actual sales. For example, 50% means about $50 of miss for every $100 in actual sales. Lower is better; past performance cannot guarantee future results.</small>
            </> : <p>We need three past periods of this length and enough recorded sales days to test the forecast. Until then, treat the estimate as untested.</p>}
          </div>
        </section>

      </>}
    </>}

    {(snapshots.length > 0 || snapshotError) && <section className="card snapshotCard">
      <div className="cardHead">
        <div><span className="label">SAVED IN THIS BROWSER</span><h2>Compare forecasts with actual sales</h2></div>
        <button type="button" className="textButton" onClick={clearSavedForecasts}>Clear history</button>
      </div>
      <p className="snapshotHelp">Snapshots stay on this device. To compare one, upload the updated CSV using the same file name and the same date and sales columns. Only dates with actual records are compared.</p>
      {snapshots.map(snapshot => {
        const comparison = csv && rows.length && mapping.date >= 0 && mapping.sales >= 0
          ? compareSnapshot(snapshot, csv.fileName, csv.headers[mapping.date], csv.headers[mapping.sales], rows)
          : null
        return <article className="snapshotRow" key={snapshot.id}>
          <div>
            <strong>{snapshot.fileName} · {snapshot.horizon}-day forecast</strong>
            <small>Saved {new Date(snapshot.savedAt).toLocaleString()} · {modelLabel(snapshot.model)}</small>
          </div>
          {!csv && <p>Upload the updated sales CSV to check these forecast dates.</p>}
          {csv && !comparison && <p>The current file has no valid actual sales rows to compare yet.</p>}
          {comparison?.status === 'different-data' && <p>For a valid comparison, upload {snapshot.fileName} with the same date and sales columns.</p>}
          {comparison?.status === 'waiting' && <p>No actual sales records match these forecast dates yet.</p>}
          {comparison?.status === 'matched' && <p>
            Actuals available for {comparison.matchedDays} of {comparison.forecastDays} forecast dates.
            {comparison.wape === null
              ? ` Absolute difference: ${fmt(comparison.absoluteError)}; percentage error unavailable because actual sales sum to $0.`
              : ` Error on matched dates: ${comparison.wape.toFixed(1)}% (${fmt(comparison.absoluteError)} total absolute difference).`}
          </p>}
        </article>
      })}
    </section>}
  </main>
}
