// Stereo 70 (EPSG:3844). Fără +towgs84 proj4 sare peste transformarea de datum
// Pulkovo 1942(58) → WGS84 și toate punctele ajung deplasate cu ~150 m în România.
export const STEREO70 =
  "+proj=sterea +lat_0=46 +lon_0=25 +k=0.99975 +x_0=500000 +y_0=500000 +ellps=krass +towgs84=2.329,-147.042,-92.08,0.309,-0.325,-0.497,5.69 +units=m +no_defs +type=crs";

// Definiția veche, păstrată doar ca să putem recupera X/Y exacte din lon/lat
// stocate înainte de corecție.
export const STEREO70_LEGACY =
  "+proj=sterea +lat_0=46 +lon_0=25 +k=0.99975 +x_0=500000 +y_0=500000 +ellps=krass +units=m +no_defs +type=crs";
