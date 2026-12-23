// Numbers and amounts align right like a spreadsheet; dates and text stay left. Only the shown text
// is known here, so "TOP 10" and "R12" read as labels, not as Tongan or South African money.
const codes =
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG";
const money = `(?:[A-Z]{0,3}\\p{Sc}|(?:${codes.replaceAll(" ", "|")}|[Kk]r|zł|Kč|Ft|[Ll]ei|Rs|Rp|RM|SFr|руб|грн|лв)\\.?|Fr\\.)`;
// Signs and brackets can stand on either side of the currency.
const amount = new RegExp(`^[-+(]?${money}?[-+(]?\\d[\\d,.]*(?:${money}|\\D{1,3})?\\)?$`, "u");
const date = /\d\.\d{1,2}\.\d|\d(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|am|pm)$/i;

export function isAmount(value: string) {
  const text = value.replace(/\s/g, "");
  return amount.test(text) && !date.test(text);
}
