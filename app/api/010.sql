-- Account presentation settings only; no task/journal/habit data changes.
-- Store a canonical set of hidden modules and an exact permutation of groups.
CREATE TABLE IF NOT EXISTS account_preferences (
 owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 schema_version integer NOT NULL DEFAULT 1 CHECK(schema_version=1),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 hidden_modules text[] NOT NULL DEFAULT ARRAY[]::text[],
 group_order text[] NOT NULL DEFAULT ARRAY['planning','finance','health','development','personal'],
 CHECK(hidden_modules=array_remove(ARRAY[
   CASE WHEN 'tasks'=ANY(hidden_modules) THEN 'tasks'::text END,
   CASE WHEN 'work'=ANY(hidden_modules) THEN 'work' END,
   CASE WHEN 'personal_projects'=ANY(hidden_modules) THEN 'personal_projects' END,
   CASE WHEN 'goals'=ANY(hidden_modules) THEN 'goals' END,
   CASE WHEN 'habits'=ANY(hidden_modules) THEN 'habits' END,
   CASE WHEN 'finance'=ANY(hidden_modules) THEN 'finance' END,
   CASE WHEN 'sport'=ANY(hidden_modules) THEN 'sport' END,
   CASE WHEN 'nutrition'=ANY(hidden_modules) THEN 'nutrition' END,
   CASE WHEN 'sleep'=ANY(hidden_modules) THEN 'sleep' END,
   CASE WHEN 'meditation'=ANY(hidden_modules) THEN 'meditation' END,
   CASE WHEN 'wellbeing'=ANY(hidden_modules) THEN 'wellbeing' END,
   CASE WHEN 'health_metrics'=ANY(hidden_modules) THEN 'health_metrics' END,
   CASE WHEN 'learning'=ANY(hidden_modules) THEN 'learning' END,
   CASE WHEN 'notes'=ANY(hidden_modules) THEN 'notes' END,
   CASE WHEN 'knowledge'=ANY(hidden_modules) THEN 'knowledge' END,
   CASE WHEN 'journal'=ANY(hidden_modules) THEN 'journal' END,
   CASE WHEN 'contacts'=ANY(hidden_modules) THEN 'contacts' END,
   CASE WHEN 'life_review'=ANY(hidden_modules) THEN 'life_review' END,
   CASE WHEN 'documents_assets'=ANY(hidden_modules) THEN 'documents_assets' END
 ],NULL)),
 CHECK(array_ndims(group_order)=1 AND array_lower(group_order,1)=1
   AND cardinality(group_order)=5 AND array_position(group_order,NULL) IS NULL
   AND group_order<@ARRAY['planning','finance','health','development','personal']
   AND group_order@>ARRAY['planning','finance','health','development','personal'])
);
