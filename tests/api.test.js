'use strict';

const request = require('supertest');
const app = require('../src/app');
const { pool, init } = require('../src/db');

// Testes de integracao: requisicoes HTTP reais contra a aplicacao, com um
// PostgreSQL de verdade por tras. No pipeline o banco sobe como service
// container; na maquina do desenvolvedor, pelo docker compose.
describe('API de tarefas', () => {
  beforeAll(async () => {
    await init();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE tasks RESTART IDENTITY');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('GET /health responde ok com o banco conectado', async () => {
    const resposta = await request(app).get('/health').expect(200);
    expect(resposta.body).toEqual({ status: 'ok', banco: 'conectado' });
  });

  it('POST /tasks cria a tarefa e responde 201', async () => {
    const resposta = await request(app)
      .post('/tasks')
      .send({ title: 'Escrever o Dockerfile' })
      .expect(201);

    expect(resposta.body).toEqual({ id: 1, title: 'Escrever o Dockerfile', status: 'pendente' });
  });

  it('POST /tasks responde 400 com titulo invalido', async () => {
    const resposta = await request(app).post('/tasks').send({ title: 'ab' }).expect(400);
    expect(resposta.body.erro).toMatch(/pelo menos 3 caracteres/);
  });

  it('persiste a tarefa entre requisicoes', async () => {
    await request(app).post('/tasks').send({ title: 'Primeira tarefa' });

    const resposta = await request(app).get('/tasks').expect(200);
    expect(resposta.body).toHaveLength(1);
    expect(resposta.body[0].title).toBe('Primeira tarefa');
  });

  it('GET /tasks?status=concluida filtra a listagem', async () => {
    const criada = await request(app).post('/tasks').send({ title: 'Tarefa concluida' });
    await request(app).post('/tasks').send({ title: 'Tarefa pendente' });
    await request(app).patch(`/tasks/${criada.body.id}/concluir`);

    const resposta = await request(app).get('/tasks?status=concluida').expect(200);
    expect(resposta.body).toHaveLength(1);
    expect(resposta.body[0].title).toBe('Tarefa concluida');
  });

  it('GET /tasks com status invalido responde 400', async () => {
    await request(app).get('/tasks?status=arquivada').expect(400);
  });

  it('PATCH /tasks/:id/concluir marca como concluida', async () => {
    const criada = await request(app).post('/tasks').send({ title: 'Tarefa para concluir' });

    const resposta = await request(app).patch(`/tasks/${criada.body.id}/concluir`).expect(200);
    expect(resposta.body.status).toBe('concluida');
  });

  it('DELETE /tasks/:id apaga a tarefa e responde 204', async () => {
    const criada = await request(app).post('/tasks').send({ title: 'Tarefa descartavel' });

    await request(app).delete(`/tasks/${criada.body.id}`).expect(204);
    await request(app).get(`/tasks/${criada.body.id}`).expect(404);
  });

  it('responde 404 para tarefa inexistente', async () => {
    await request(app).get('/tasks/99').expect(404);
    await request(app).patch('/tasks/99/concluir').expect(404);
    await request(app).delete('/tasks/99').expect(404);
  });

  it('serve a interface na raiz', async () => {
    const resposta = await request(app).get('/').expect(200);
    expect(resposta.text).toMatch(/TaskFlow/);
  });

  describe('tratamento de erros', () => {
    it('nao vaza detalhe interno quando ocorre um erro inesperado', async () => {
      const consultaOriginal = pool.query;
      const silenciarLog = jest.spyOn(console, 'error').mockImplementation(() => {});

      // Simula uma falha de infraestrutura: a mensagem carrega informacao que
      // nao pode chegar ao cliente.
      pool.query = async () => {
        throw new Error('conexao recusada por servidor-interno-secreto:5432');
      };

      try {
        const resposta = await request(app).get('/tasks').expect(500);

        expect(resposta.body.erro).toBe('Erro interno no servidor.');
        expect(JSON.stringify(resposta.body)).not.toMatch(/servidor-interno-secreto/);
      } finally {
        pool.query = consultaOriginal;
        silenciarLog.mockRestore();
      }
    });

    it('mostra a mensagem dos erros de negocio', async () => {
      const resposta = await request(app).post('/tasks').send({ title: 'ab' }).expect(400);
      expect(resposta.body.erro).toMatch(/pelo menos 3 caracteres/);
    });
  });

  describe('observabilidade', () => {
    it('GET /metrics expoe as metricas no formato do Prometheus', async () => {
      const resposta = await request(app).get('/metrics').expect(200);

      expect(resposta.headers['content-type']).toMatch(/text\/plain/);
      // Metricas de processo, que atendem o painel de consumo de recursos.
      expect(resposta.text).toMatch(/process_resident_memory_bytes/);
      expect(resposta.text).toMatch(/process_cpu_seconds_total/);
    });

    it('conta as requisicoes e mede a duracao por rota', async () => {
      await request(app).post('/tasks').send({ title: 'Tarefa observada' });
      await request(app).get('/tasks');

      const resposta = await request(app).get('/metrics').expect(200);

      expect(resposta.text).toMatch(/http_requests_total\{.*rota="\/tasks".*\}/);
      expect(resposta.text).toMatch(/http_request_duration_seconds_bucket/);
    });

    it('usa o padrao da rota e nao o id, para nao explodir a cardinalidade', async () => {
      const criada = await request(app).post('/tasks').send({ title: 'Tarefa com id' });
      await request(app).get(`/tasks/${criada.body.id}`);

      const resposta = await request(app).get('/metrics').expect(200);

      expect(resposta.text).toMatch(/rota="\/tasks\/:id"/);
      expect(resposta.text).not.toMatch(new RegExp(`rota="/tasks/${criada.body.id}"`));
    });

    it('registra o status das respostas com erro', async () => {
      await request(app).get('/tasks/99').expect(404);

      const resposta = await request(app).get('/metrics').expect(200);
      expect(resposta.text).toMatch(/http_requests_total\{.*status="404".*\}/);
    });
  });
});
