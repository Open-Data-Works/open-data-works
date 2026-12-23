/**
 * The year of `governments.population`. The directory's populations come from one file, Census's
 * 2022 Government Units listing, whose POPULATION_YEAR column says 2021 for all but the units
 * below. The load does not keep that column, so the exceptions are listed here (read from
 * govt_units_2022.ZIP, 2026-12-23). A new listing needs a new default and a new list.
 */
export const DIRECTORY_POPULATION_YEAR = 2021;

/** governments.id → population year, where it is not DIRECTORY_POPULATION_YEAR. */
export const DIRECTORY_POPULATION_YEAR_EXCEPTIONS: Readonly<Record<string, number>> = {
  "101399": 2020,
  "103055": 2020,
  "104811": 2007,
  "105360": 2010,
  "107587": 2015,
  "108521": 2017,
  "108522": 2017,
  "108523": 2017,
  "108524": 2017,
  "110239": 2020,
  "111413": 2010,
  "124939": 2020,
  "127191": 2006,
  "127628": 2020,
  "133028": 2000,
  "139098": 2017,
  "162945": 2017,
  "164921": 2015,
  "165594": 2006,
  "165596": 2006,
  "166270": 2007,
  "166545": 2017,
  "168825": 2017,
  "169115": 2015,
  "169177": 2010,
  "169868": 2015,
  "169869": 2017,
  "169870": 2017,
  "169871": 2017,
  "169872": 2017,
  "169873": 2017,
  "169874": 2017,
  "169875": 2017,
  "169876": 2017,
  "171132": 2020,
  "175255": 2006,
  "175632": 2006,
  "176012": 2020,
  "176097": 2020,
  "176736": 2020,
  "183701": 2020,
  "186439": 2017,
  "189810": 2020,
  "193811": 2015,
  "198539": 2020,
  "208561": 2020,
  "219553": 2017,
  "224809": 2020,
  "244878": 2010,
  "244879": 2010,
  "245496": 2019,
  "248439": 2020,
  "249467": 2000,
  "250385": 2019,
  "250390": 2020,
  "250555": 2018,
  "251235": 2022,
  "251252": 2022,
  "251374": 2020,
  "251375": 2020,
};

export function directoryPopulationYear(governmentId: string): number {
  return Object.hasOwn(DIRECTORY_POPULATION_YEAR_EXCEPTIONS, governmentId)
    ? DIRECTORY_POPULATION_YEAR_EXCEPTIONS[governmentId]!
    : DIRECTORY_POPULATION_YEAR;
}
