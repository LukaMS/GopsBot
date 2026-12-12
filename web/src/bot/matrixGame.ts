/**
 * Zero-sum matrix games for the search bot (plan 2.1). `solveMatrixGame` is a port of
 * `solve_matrix_game` in `training/gops_rl/solver.py`: the same saddle-point check, tableau and
 * Bland's rule, so both sides pick the same equilibrium. If the simplex ever fails (it shouldn't:
 * Bland's rule terminates), regret matching gives an approximate equilibrium instead.
 */

export interface MatrixGameSolution {
  /** The game's value for the row player, who maximizes. */
  readonly value: number
  readonly row: Float64Array
  readonly column: Float64Array
}

const EPSILON = 1e-12
/**
 * Ratio-test entries at or below this are round-off, not pivots: two equal payoff rows (common in
 * endgames) leave a tableau row at noise level, and pivoting on it wrecks the tableau (plan 2.2).
 */
const PIVOT_EPSILON = 1e-9
const MAX_PIVOTS = 1000

/** `matrix[i][j]` is the row player's payoff when row i meets column j. */
export function solveMatrixGame(matrix: readonly (readonly number[])[]): MatrixGameSolution {
  const rows = matrix.length
  const columns = rows > 0 ? matrix[0].length : 0
  if (rows === 0 || columns === 0 || matrix.some((row) => row.length !== columns)) {
    throw new Error('The payoff must be a non-empty rectangular matrix.')
  }
  if (matrix.some((row) => row.some((entry) => !Number.isFinite(entry)))) {
    throw new Error('The payoff has a value that is not a finite number.')
  }
  return simplex(matrix, rows, columns) ?? regretMatching(matrix)
}

function simplex(matrix: readonly (readonly number[])[], rows: number, columns: number): MatrixGameSolution | null {
  const rowMinima = matrix.map((row) => Math.min(...row))
  const columnMaxima = Array.from({ length: columns }, (_, j) => Math.max(...matrix.map((row) => row[j])))
  const lower = Math.max(...rowMinima)
  const upper = Math.min(...columnMaxima)
  if (upper - lower <= EPSILON) {
    // A pure saddle point; like NumPy's argmax/argmin, take the first index on ties.
    const row = new Float64Array(rows)
    const column = new Float64Array(columns)
    row[rowMinima.indexOf(lower)] = 1
    column[columnMaxima.indexOf(upper)] = 1
    return { value: lower, row, column }
  }

  // Column player's LP: max sum(y) s.t. (A + shift) y <= 1, y >= 0, with slack variables.
  const shift = 1 - Math.min(...rowMinima)
  const width = columns + rows + 1
  const tableau = Array.from({ length: rows + 1 }, () => new Float64Array(width))
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < columns; j += 1) tableau[i][j] = matrix[i][j] + shift
    tableau[i][columns + i] = 1
    tableau[i][width - 1] = 1
  }
  for (let j = 0; j < columns; j += 1) tableau[rows][j] = -1
  const basis = Array.from({ length: rows }, (_, i) => columns + i)

  let converged = false
  for (let pivots = 0; pivots < MAX_PIVOTS; pivots += 1) {
    let entering = -1
    for (let index = 0; index < columns + rows; index += 1) {
      if (tableau[rows][index] < -EPSILON) {
        entering = index
        break
      }
    }
    if (entering < 0) {
      converged = true
      break
    }
    let bestRatio = Infinity
    let leaving = -1
    for (let row = 0; row < rows; row += 1) {
      if (tableau[row][entering] > PIVOT_EPSILON) {
        const ratio = Math.max(tableau[row][width - 1], 0) / tableau[row][entering]
        if (ratio < bestRatio - EPSILON || (Math.abs(ratio - bestRatio) <= EPSILON && basis[row] < basis[leaving])) {
          bestRatio = ratio
          leaving = row
        }
      }
    }
    if (leaving < 0) return null // unbounded: cannot happen with a positive matrix
    const divisor = tableau[leaving][entering]
    const pivot = tableau[leaving].map((entry) => entry / divisor)
    for (let row = 0; row <= rows; row += 1) {
      if (row === leaving) continue
      const factor = tableau[row][entering]
      const target = tableau[row]
      for (let column = 0; column < width; column += 1) target[column] -= factor * pivot[column]
    }
    tableau[leaving] = pivot
    basis[leaving] = entering
  }
  if (!converged) return null

  const total = tableau[rows][width - 1]
  const column = new Float64Array(columns)
  basis.forEach((variable, row) => {
    if (variable < columns) column[variable] = Math.max(tableau[row][width - 1], 0)
  })
  const row = new Float64Array(rows)
  for (let i = 0; i < rows; i += 1) row[i] = Math.max(tableau[rows][columns + i], 0)
  const rowSum = row.reduce((sum, entry) => sum + entry, 0)
  const columnSum = column.reduce((sum, entry) => sum + entry, 0)
  if (!(total > 0) || !(rowSum > 0) || !(columnSum > 0)) return null
  for (let i = 0; i < rows; i += 1) row[i] /= rowSum
  for (let j = 0; j < columns; j += 1) column[j] /= columnSum
  return { value: 1 / total - shift, row, column }
}

/** Expected payoff of mixed strategies `row` and `column`. */
export function gameValue(matrix: readonly (readonly number[])[], row: ArrayLike<number>, column: ArrayLike<number>): number {
  let value = 0
  matrix.forEach((entries, i) => entries.forEach((entry, j) => (value += row[i] * entry * column[j])))
  return value
}

/**
 * Regret matching+ in self-play with linearly weighted averages. The average strategies
 * converge to an equilibrium; on a 13x13 game a few thousand iterations reach about 1e-3.
 */
export function regretMatching(matrix: readonly (readonly number[])[], iterations = 5000): MatrixGameSolution {
  const rows = matrix.length
  const columns = matrix[0].length
  const rowRegret = new Float64Array(rows)
  const columnRegret = new Float64Array(columns)
  const rowAverage = new Float64Array(rows)
  const columnAverage = new Float64Array(columns)
  const rowStrategy = new Float64Array(rows)
  const columnStrategy = new Float64Array(columns)
  const rowPayoff = new Float64Array(rows)
  const columnPayoff = new Float64Array(columns)
  const normalize = (regret: Float64Array, strategy: Float64Array) => {
    const total = regret.reduce((sum, entry) => sum + entry, 0)
    for (let i = 0; i < strategy.length; i += 1) strategy[i] = total > 0 ? regret[i] / total : 1 / strategy.length
  }
  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    normalize(rowRegret, rowStrategy)
    normalize(columnRegret, columnStrategy)
    rowPayoff.fill(0)
    columnPayoff.fill(0)
    for (let i = 0; i < rows; i += 1) {
      for (let j = 0; j < columns; j += 1) {
        rowPayoff[i] += matrix[i][j] * columnStrategy[j]
        columnPayoff[j] -= matrix[i][j] * rowStrategy[i]
      }
    }
    const rowExpected = rowPayoff.reduce((sum, payoff, i) => sum + payoff * rowStrategy[i], 0)
    const columnExpected = columnPayoff.reduce((sum, payoff, j) => sum + payoff * columnStrategy[j], 0)
    for (let i = 0; i < rows; i += 1) {
      rowRegret[i] = Math.max(0, rowRegret[i] + rowPayoff[i] - rowExpected)
      rowAverage[i] += iteration * rowStrategy[i]
    }
    for (let j = 0; j < columns; j += 1) {
      columnRegret[j] = Math.max(0, columnRegret[j] + columnPayoff[j] - columnExpected)
      columnAverage[j] += iteration * columnStrategy[j]
    }
  }
  const rowTotal = rowAverage.reduce((sum, entry) => sum + entry, 0)
  const columnTotal = columnAverage.reduce((sum, entry) => sum + entry, 0)
  for (let i = 0; i < rows; i += 1) rowAverage[i] /= rowTotal
  for (let j = 0; j < columns; j += 1) columnAverage[j] /= columnTotal
  return { value: gameValue(matrix, rowAverage, columnAverage), row: rowAverage, column: columnAverage }
}
