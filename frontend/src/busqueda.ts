export function normalizarBusqueda(texto: string) {
  return texto.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-ES");
}
