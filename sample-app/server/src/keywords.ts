// Keyword gathering: skills named in job descriptions, compared with the resume.
// Deterministic dictionary matching; an AI provider can replace `extractKeywords` later without changing callers.

const SKILLS: Record<string, RegExp> = {
  // languages
  "Python": /\bpython\b/i, "Java": /\bjava\b(?!\s*script)/i, "JavaScript": /\bjavascript\b|\bjs\b/i, "TypeScript": /\btypescript\b/i,
  "C#": /c#|\.net\b|dotnet/i, "C++": /c\+\+/i, "Go": /\bgolang\b|\bgo\b(?= (developer|engineer|services|microservices))/i, "Rust": /\brust\b/i,
  "Kotlin": /\bkotlin\b/i, "Swift": /\bswift\b/i, "SQL": /\bsql\b/i, "R": /\bR\b(?= (programming|language|studio))|\brstudio\b/, "Scala": /\bscala\b/i,
  "Ruby": /\bruby\b|\brails\b/i, "PHP": /\bphp\b/i, "Bash/Shell": /\bbash\b|shell script/i, "PowerShell": /\bpowershell\b/i,
  // web / frameworks
  "React": /\breact(\.js|js)?\b(?! native)/i, "React Native": /react native/i, "Angular": /\bangular\b/i, "Vue": /\bvue(\.js)?\b/i,
  "Node.js": /\bnode(\.js|js)?\b/i, "Spring": /\bspring( boot)?\b/i, "Django": /\bdjango\b/i, "Flask": /\bflask\b/i, "FastAPI": /\bfastapi\b/i,
  "GraphQL": /\bgraphql\b/i, "REST APIs": /\bREST\b|\b[Rr][Ee][Ss][Tt](?:ful\b|[\s-]+(?:[Aa][Pp][Ii]s?|services?|endpoints?)\b)/, "HTML/CSS": /\bhtml\b|\bcss\b/i, "Microservices": /micro-?services/i,
  // cloud / devops
  "AWS": /\baws\b|amazon web services/i, "Azure": /\bazure\b/i, "GCP": /\bgcp\b|google cloud/i, "Docker": /\bdocker\b/i, "Kubernetes": /\bkubernetes\b|\bk8s\b/i,
  "Terraform": /\bterraform\b/i, "CI/CD": /ci\/cd|continuous (integration|delivery|deployment)/i, "Jenkins": /\bjenkins\b/i, "GitHub Actions": /github actions/i,
  "Git": /\bgit\b/i, "Linux": /\blinux\b|\bunix\b/i, "Ansible": /\bansible\b/i,
  // data / AI
  "Spark": /\bspark\b|pyspark/i, "Snowflake": /\bsnowflake\b/i, "Databricks": /\bdatabricks\b/i, "Kafka": /\bkafka\b/i, "Airflow": /\bairflow\b/i,
  "Tableau": /\btableau\b/i, "Power BI": /power ?bi\b/i, "Excel": /\bexcel\b/i, "Pandas": /\bpandas\b/i, "Machine learning": /machine learning|\bml\b/i,
  "LLMs / GenAI": /\bllms?\b|generative ai|gen ?ai|large language model/i, "PyTorch": /\bpytorch\b/i, "TensorFlow": /\btensorflow\b/i,
  "PostgreSQL": /\bpostgres(ql)?\b/i, "MySQL": /\bmysql\b/i, "MongoDB": /\bmongo(db)?\b/i, "Oracle DB": /\boracle (database|db|pl\/sql)\b|pl\/sql/i, "ETL": /\betl\b|\belt\b/i,
  // security / IT
  "Networking": /\btcp\/ip\b|\bdns\b|\bnetworking\b/i, "Active Directory": /active directory|\bentra\b/i, "ServiceNow": /servicenow/i, "Salesforce": /salesforce/i,
  "SAP": /\bsap\b/i, "Security+": /security\+|comptia/i, "SIEM": /\bsiem\b|splunk/i, "ITIL": /\bitil\b/i,
  // product / project
  "Agile": /\bagile\b/i, "Scrum": /\bscrum\b/i, "Jira": /\bjira\b/i, "Confluence": /\bconfluence\b/i, "Roadmapping": /road ?map/i,
  "User research": /user research|customer interviews|usability/i, "A/B testing": /a\/b test/i, "Stakeholder management": /stakeholder/i,
  "PMP": /\bpmp\b/i, "Figma": /\bfigma\b/i, "Data analysis": /data analysis|analyz(e|ing) data/i, "Communication": /communication skills/i,
  "Testing / QA": /unit test|test automation|selenium|cypress|playwright|\bqa\b/i, "System design": /system design|distributed systems/i,
};

export function extractKeywords(text: string): string[] {
  if (!text) return [];
  return Object.entries(SKILLS).filter(([, re]) => re.test(text)).map(([k]) => k);
}

/** Keywords that appear in the report's jobs but not in the resume, most frequent first. */
export function suggestions(jobs: { keywords: string[] }[], resume: string[]): { keyword: string; jobs: number }[] {
  const have = new Set(resume.map(x => x.toLowerCase())), count = new Map<string, number>();
  for (const j of jobs) for (const k of j.keywords) if (!have.has(k.toLowerCase())) count.set(k, (count.get(k) ?? 0) + 1);
  return [...count].map(([keyword, n]) => ({ keyword, jobs: n })).sort((a, b) => b.jobs - a.jobs).slice(0, 15);
}
