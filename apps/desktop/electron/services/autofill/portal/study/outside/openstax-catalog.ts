/**
 * OpenStax's free textbooks (CC BY, read online at openstax.org). OpenStax has no public search, so a
 * book is matched to a term by the words of its subject, kept here by hand from the live catalog
 * (openstax.org/apps/cms/api/v2/pages/?type=books.Book, English books, checked 2026-12-20). A book is
 * a match only when the term shares a keyword with it, never on a guess about the course.
 */
export interface OpenStaxBook {
  slug: string
  title: string
  /** Stemmed words (see `stem`) that say what the book teaches. */
  keywords: string[]
}

const book = (slug: string, title: string, words: string): OpenStaxBook => ({ slug, title, keywords: words.split(/\s+/) })

export const OPENSTAX_BOOKS: readonly OpenStaxBook[] = [
  book('principles-microeconomics-3e', 'Principles of Microeconomics 3e', 'microeconomic supply demand elasticity price pricing market monopoly oligopoly competition firm consumer surplus externality tax labor wage'),
  book('principles-macroeconomics-3e', 'Principles of Macroeconomics 3e', 'macroeconomic inflation unemployment gdp fiscal monetary recession growth trade exchange inflation income employment'),
  book('principles-economics-3e', 'Principles of Economics 3e', 'economic economy scarcity opportunity trade development'),
  book('american-government-4e', 'American Government 4e', 'government congress constitution federalism election policy civil right democracy president court'),
  book('introduction-political-science', 'Introduction to Political Science', 'political politic state regime ideology democracy power international'),
  book('introduction-sociology-3e', 'Introduction to Sociology 3e', 'sociology social gender inequality race class society culture family deviance stratification feminist feminism'),
  book('introduction-anthropology', 'Introduction to Anthropology', 'anthropology culture kinship ethnography language evolution archaeology'),
  book('psychology-2e', 'Psychology 2e', 'psychology cognition memory learning emotion personality behavior perception development'),
  book('lifespan-development', 'Lifespan Development', 'lifespan childhood adolescence aging attachment development'),
  book('introduction-philosophy', 'Introduction to Philosophy', 'philosophy ethic moral logic epistemology metaphysics'),
  book('business-ethics', 'Business Ethics', 'ethic corporate responsibility stakeholder'),
  book('us-history', 'U.S. History', 'american colonial revolution civil reconstruction immigration'),
  book('world-history-volume-1', 'World History, Volume 1: to 1500', 'ancient medieval empire dynasty civilization'),
  book('world-history-volume-2', 'World History, Volume 2: from 1400', 'colonial imperialism industrial revolution modern empire'),
  book('principles-management', 'Principles of Management', 'management leadership planning organizing motivation'),
  book('principles-marketing', 'Principles of Marketing', 'marketing brand advertising consumer segmentation promotion'),
  book('introduction-business-2e', 'Introduction to Business 2e', 'business entrepreneurship operations'),
  book('organizational-behavior', 'Organizational Behavior', 'organizational team motivation leadership workplace culture'),
  book('principles-financial-accounting', 'Principles of Accounting, Volume 1: Financial Accounting', 'accounting ledger asset liability equity statement'),
  book('principles-managerial-accounting', 'Principles of Accounting, Volume 2: Managerial Accounting', 'managerial cost budget variance'),
  book('principles-finance-2e', 'Principles of Finance 2e', 'finance interest bond stock risk portfolio valuation'),
  book('introductory-statistics-2e', 'Introductory Statistics 2e', 'statistic probability distribution hypothesis regression sample variance correlation'),
  book('introductory-business-statistics-2e', 'Introductory Business Statistics 2e', 'statistic forecasting regression sampling'),
  book('principles-data-science', 'Principles of Data Science', 'data science machine learning'),
  book('calculus-volume-1', 'Calculus Volume 1', 'calculus derivative limit integral function'),
  book('calculus-volume-2', 'Calculus Volume 2', 'integration series sequence differential'),
  book('calculus-volume-3', 'Calculus Volume 3', 'vector multivariable partial gradient'),
  book('precalculus-2e', 'Precalculus 2e', 'trigonometry function polynomial exponential logarithm'),
  book('college-algebra-2e', 'College Algebra 2e', 'algebra equation polynomial inequality matrix'),
  book('biology-2e', 'Biology 2e', 'biology cell gene dna evolution photosynthesis metabolism ecology protein genetic'),
  book('concepts-biology', 'Concepts of Biology', 'biology organism ecosystem heredity'),
  book('microbiology', 'Microbiology', 'microbiology bacteria virus microbe immune pathogen'),
  book('anatomy-and-physiology-2e', 'Anatomy and Physiology 2e', 'anatomy physiology organ tissue muscle nervous skeletal'),
  book('chemistry-2e', 'Chemistry 2e', 'chemistry atom molecule reaction bond acid thermodynamics equilibrium'),
  book('organic-chemistry', 'Organic Chemistry: A Tenth Edition', 'organic compound synthesis alkene'),
  book('university-physics-volume-1', 'University Physics Volume 1', 'physics mechanics force energy momentum motion wave'),
  book('university-physics-volume-2', 'University Physics Volume 2', 'thermodynamics electricity magnetism circuit'),
  book('astronomy-2e', 'Astronomy 2e', 'astronomy star galaxy planet universe'),
  book('introduction-computer-science', 'Introduction to Computer Science', 'computer algorithm programming software'),
  book('introduction-python-programming', 'Introduction to Python Programming', 'python programming loop variable'),
  book('writing-guide', 'Writing Guide with Handbook', 'writing essay argument rhetoric citation thesis'),
  book('fundamentals-nursing', 'Fundamentals of Nursing', 'nursing patient clinical care'),
  book('nutrition', 'Nutrition for Nurses', 'nutrition diet vitamin nutrient'),
  book('introduction-behavioral-neuroscience', 'Introduction to Behavioral Neuroscience', 'neuroscience brain neuron behavior')
]

export const openStaxUrl = (b: OpenStaxBook): string => `https://openstax.org/details/books/${b.slug}`
