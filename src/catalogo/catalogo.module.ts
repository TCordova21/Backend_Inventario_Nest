import { Module } from '@nestjs/common';
import { CatalogosController } from './catalogo.controller';
import { CatalogosService } from './catalogo.service';
import { CompartirController } from './compartir.controller';

@Module({
  controllers: [CatalogosController, CompartirController],
  providers: [CatalogosService]
})
export class CatalogoModule {}
