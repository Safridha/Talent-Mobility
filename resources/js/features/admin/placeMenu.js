const GAP = 6
const MARGIN = 8
const NARROW_MAX_WIDTH = 700
// Di HP, bilah navigasi bawah yang melayang menutupi sekitar 96px bagian bawah layar.
const BOTTOM_NAV_RESERVE = 96

/**
 * Menempatkan menu `position: fixed` tepat di bawah (atau di atas, bila tidak muat) tombol pemicunya,
 * selalu di dalam layar. `rect` = getBoundingClientRect() tombol, `width` = lebar menu yang diinginkan,
 * `height` = tinggi menu yang sudah dirender (0 saat belum diketahui).
 *
 * Di layar sempit, tombol selebar kolom (mis. "Unduh" di toolbar) membuat menu sama lebar dan sejajar kiri
 * dengan tombolnya; tombol kecil (di baris tabel) menempel ke tepi kanan tombol lalu dijepit ke dalam layar.
 * Lebar yang dihitung di sini dipakai langsung sebagai lebar menu (tidak ada lagi lebar paksaan di CSS).
 */
export function placeMenu(rect, { width: preferredWidth, height = 0 }) {
  const viewportWidth = document.documentElement.clientWidth
  const viewportHeight = window.innerHeight
  const narrow = viewportWidth <= NARROW_MAX_WIDTH
  const maxWidth = viewportWidth - MARGIN * 2
  const matchTrigger = narrow && rect.width >= 200

  const width = Math.min(matchTrigger ? rect.width : preferredWidth, maxWidth)
  const wantedLeft = matchTrigger ? rect.left : rect.right - width
  const left = Math.min(Math.max(MARGIN, wantedLeft), Math.max(MARGIN, viewportWidth - width - MARGIN))

  const bottomLimit = viewportHeight - MARGIN - (narrow ? BOTTOM_NAV_RESERVE : 0)
  const below = rect.bottom + GAP
  const opensUpwards = height > 0 && below + height > bottomLimit && rect.top - GAP - height > MARGIN
  return { top: opensUpwards ? rect.top - GAP - height : below, left, width }
}
