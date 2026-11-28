export const SCHEMA_INFO_QUERY = `RETURN {
  database: (INFO FOR DB STRUCTURE),
  tables: (INFO FOR DB STRUCTURE).tables.map(|$table| {
    name: $table.name,
    definition: (INFO FOR TABLE $table.name STRUCTURE)
  })
};`;
