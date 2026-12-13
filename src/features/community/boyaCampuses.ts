import zh from '../../locales/zh-CN.json'

// The source returns campus names in Chinese independent of the UI language.
const source = zh.community.boya
const keys = ['xueyuanlu', 'shahe', 'hangzhou'] as const
const names = keys.map(key => source[key])

export function singleCampus(value: string): string {
  const name = value.trim()
  return name === source.allCampuses || name.includes('、') ? '' : name
}

export function campusChoices(values: Set<string>, school: string) {
  const other = new Set<string>()
  let buaa = school === '4111010006'
  for (const raw of values) {
    for (const part of raw.split('、')) {
      const name = part.trim()
      if (name === source.allCampuses || names.includes(name)) buaa = true
      else if (name) other.add(name)
    }
  }
  const options = buaa ? keys.map(key => ({ name: source[key], key })) : []
  return [...options, ...Array.from(other, name => ({ name, key: null }))]
}
