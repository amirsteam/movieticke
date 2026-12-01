const Movie = require('../../../src/models/Movie.model');
const { createMovie } = require('../../helpers');

/** Movie model regressions (Milestone 3). */

describe('Movie text index', () => {
  beforeAll(async () => {
    await Movie.init(); // the text index must exist for the regression to mean anything
  });

  // MongoDB reads a field named `language` as the text-search language and used to
  // reject every insert whose language it does not know (Nepali, Hindi, ...).
  test.each(Movie.schema.path('language').enumValues)('a %s movie can be saved', async (language) => {
    await expect(createMovie({ language })).resolves.toMatchObject({ language });
  });

  test('ranks a title match above a description match', async () => {
    await createMovie({ title: 'Loot', description: 'Set in Pokhara' });
    await createMovie({ title: 'Pokhara Diaries', description: 'A road trip' });

    const results = await Movie.find(
      { $text: { $search: 'pokhara' } },
      { score: { $meta: 'textScore' } }
    ).sort({ score: { $meta: 'textScore' } });

    expect(results.map((m) => m.title)).toEqual(['Pokhara Diaries', 'Loot']);
  });
});

describe('Movie hooks', () => {
  test('a slug is generated when none is given (title + id suffix)', async () => {
    const movie = await createMovie({ title: 'Jatra' });

    expect(movie.slug).toBe(`jatra-${movie._id.toString().slice(-6)}`);
  });

  test('a coming_soon movie whose release date has passed is saved as now_showing', async () => {
    const movie = await createMovie({ status: 'coming_soon', releaseDate: new Date(Date.now() - 1000) });

    expect(movie.status).toBe('now_showing');
  });
});
