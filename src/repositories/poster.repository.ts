import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Poster } from 'src/entity/poster.entity';
import { Not, Repository } from 'typeorm';

@Injectable()
export class PosterRepository {
  constructor(
    @InjectRepository(Poster)
    private readonly repo: Repository<Poster>,
  ) {}

  /** A user's posters, oldest first. */
  async findAllByUser(userId: string): Promise<Poster[]> {
    return this.repo.find({ where: { userId }, order: { id: 'ASC' } });
  }

  async findMine(userId: string, id: number): Promise<Poster | null> {
    return this.repo.findOne({ where: { id, userId } });
  }

  async create(userId: string, name: string): Promise<Poster> {
    return this.repo.save(
      this.repo.create({ userId, name, items: [], currentItemId: null }),
    );
  }

  async save(poster: Poster): Promise<Poster> {
    return this.repo.save(poster);
  }

  /** Takes the user's other posters off their TV. */
  async takeOthersOffTv(userId: string, keepId: number): Promise<void> {
    await this.repo.update(
      { userId, onTv: true, id: Not(keepId) },
      { onTv: false },
    );
  }

  async remove(poster: Poster): Promise<void> {
    await this.repo.remove(poster);
  }
}
