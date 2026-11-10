// ESM entry for the vendored js-aruco2 (CommonJS files, see HERKUNFT.txt).
//   AR.Detector / AR.Dictionary — marker detection, dictionaries, SVG generation
//   POS.Posit                   — planar pose (needs SVD)
//   CV                          — image helpers used by the detector
import cv from './cv.cjs'
import aruco from './aruco.cjs'
import svd from './svd.cjs'
import posit from './posit1.cjs'

export const CV = cv.CV
export const AR = aruco.AR
export const SVD = svd.SVD
export const POS = posit.POS
