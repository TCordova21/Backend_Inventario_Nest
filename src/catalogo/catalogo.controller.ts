import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  NotFoundException,
} from '@nestjs/common';

import { CatalogosService } from './catalogo.service';
import { Public } from '../auth/decorators/public.decorator';

import { ApiTags, ApiOperation } from '@nestjs/swagger';

@ApiTags('Catálogos públicos')
@Controller('catalogos')
export class CatalogosController {
  constructor(
    private readonly catalogosService: CatalogosService,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Obtener catálogo completo' })
  getCatalogo() {
    return this.catalogosService.getCatalogo();
  }

  @Get('productos')
  @Public()
  @ApiOperation({ summary: 'Obtener todos los productos del catálogo' })
  getProductos() {
    return this.catalogosService.getProductos();
  }

  @Get('productos/:id')
  @Public()
  @ApiOperation({ summary: 'Obtener detalle de un producto' })
  async getProducto(
    @Param('id', ParseIntPipe) id: number,
  ) {
    const producto = await this.catalogosService.getProducto(id);

    if (!producto) {
      throw new NotFoundException('Producto no encontrado');
    }

    return producto;
  }
}